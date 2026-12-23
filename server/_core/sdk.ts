import { COOKIE_NAME, ONE_YEAR_MS } from "@shared/const";
import { ForbiddenError } from "@shared/_core/errors";
import { parse as parseCookieHeader } from "cookie";
import type { Request } from "express";
import { SignJWT, jwtVerify } from "jose";
import type { User } from "../../drizzle/schema";
import * as db from "../db";
import { getSupabase } from "../supabase";
import { ENV } from "./env";

const isNonEmptyString = (value: unknown): value is string =>
  typeof value === "string" && value.length > 0;

export type SessionPayload = {
  openId: string;
  name: string;
};

export type AuthenticatedUser = User;

function buildLocalDevUser(): AuthenticatedUser {
  const now = new Date();
  return {
    id: 0,
    openId: "local-dev-user",
    name: "Local Dev User",
    email: "dev@localhost",
    loginMethod: "local",
    role: "admin",
    createdAt: now,
    updatedAt: now,
    lastSignedIn: now,
  };
}

class AuthService {
  private parseCookies(cookieHeader: string | undefined) {
    if (!cookieHeader) {
      return new Map<string, string>();
    }

    const parsed = parseCookieHeader(cookieHeader);
    return new Map(Object.entries(parsed));
  }

  private getSessionSecret() {
    const secret = ENV.jwtSecret;
    if (!secret) throw new Error("JWT_SECRET is not configured");
    return new TextEncoder().encode(secret);
  }

  async createSessionToken(
    openId: string,
    options: { expiresInMs?: number; name?: string } = {}
  ): Promise<string> {
    return this.signSession(
      {
        openId,
        name: options.name || "",
      },
      options
    );
  }

  async signSession(
    payload: SessionPayload,
    options: { expiresInMs?: number } = {}
  ): Promise<string> {
    const issuedAt = Date.now();
    const expiresInMs = options.expiresInMs ?? ONE_YEAR_MS;
    const expirationSeconds = Math.floor((issuedAt + expiresInMs) / 1000);
    const secretKey = this.getSessionSecret();

    return new SignJWT({
      openId: payload.openId,
      name: payload.name,
    })
      .setProtectedHeader({ alg: "HS256", typ: "JWT" })
      .setExpirationTime(expirationSeconds)
      .sign(secretKey);
  }

  async verifySession(
    cookieValue: string | undefined | null
  ): Promise<SessionPayload | null> {
    if (!cookieValue) {
      return null;
    }

    try {
      const secretKey = this.getSessionSecret();
      const { payload } = await jwtVerify(cookieValue, secretKey, {
        algorithms: ["HS256"],
      });
      const { openId, name } = payload as Record<string, unknown>;

      if (!isNonEmptyString(openId) || typeof name !== "string") {
        console.warn("[Auth] Session payload missing required fields");
        return null;
      }

      return { openId, name };
    } catch (error) {
      console.warn("[Auth] Session verification failed", String(error));
      return null;
    }
  }

  private async authenticateSupabaseToken(
    token: string
  ): Promise<AuthenticatedUser | null> {
    if (!ENV.supabaseUrl || !ENV.supabaseServiceRoleKey) {
      return null;
    }

    try {
      const supabase = getSupabase();
      const { data, error } = await supabase.auth.getUser(token);
      if (error || !data.user) {
        return null;
      }

      const supabaseUser = data.user;
      const now = new Date();
      const name =
        (typeof supabaseUser.user_metadata?.full_name === "string"
          ? supabaseUser.user_metadata.full_name
          : typeof supabaseUser.user_metadata?.name === "string"
            ? supabaseUser.user_metadata.name
            : supabaseUser.email) ?? null;

      await db.upsertUser({
        openId: supabaseUser.id,
        name,
        email: supabaseUser.email ?? null,
        loginMethod: "supabase",
        lastSignedIn: now,
      });

      const user = await db.getUserByOpenId(supabaseUser.id);
      if (user) {
        return user;
      }

      return {
        id: 0,
        openId: supabaseUser.id,
        name,
        email: supabaseUser.email ?? null,
        loginMethod: "supabase",
        role: "user",
        createdAt: now,
        updatedAt: now,
        lastSignedIn: now,
      };
    } catch (error) {
      console.warn("[Auth] Supabase token verification failed:", error);
      return null;
    }
  }

  async authenticateRequest(req: Request): Promise<AuthenticatedUser> {
    if (ENV.disableAuth) {
      return buildLocalDevUser();
    }

    const cookies = this.parseCookies(req.headers.cookie);
    const cookieToken = cookies.get(COOKIE_NAME);

    let bearerToken: string | undefined;
    const authHeader = req.headers.authorization;
    if (typeof authHeader === "string" && authHeader.startsWith("Bearer ")) {
      bearerToken = authHeader.slice(7);
    }

    // 1. Check local JWT session cookie or Bearer token signed with JWT_SECRET
    const session = await this.verifySession(cookieToken ?? bearerToken);
    if (session) {
      const signedInAt = new Date();
      const user = await db.getUserByOpenId(session.openId);
      if (!user) {
        throw ForbiddenError("User not found");
      }

      await db.upsertUser({
        openId: user.openId,
        lastSignedIn: signedInAt,
      });

      return user;
    }

    // 2. Check Supabase Auth Bearer token if present
    if (bearerToken) {
      const supabaseUser = await this.authenticateSupabaseToken(bearerToken);
      if (supabaseUser) {
        return supabaseUser;
      }
    }

    throw ForbiddenError("Authentication required");
  }
}

export const sdk = new AuthService();
