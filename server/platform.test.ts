import { afterEach, describe, expect, it, vi } from "vitest";
import { getSessionCookieOptions } from "./_core/cookies";
import { sdk } from "./_core/sdk";
import { listLLMModels } from "./_core/llm";
import { COOKIE_NAME } from "../shared/const";

afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe("standalone platform integration", () => {
  it("throws a clear error when GEMINI_API_KEY is absent", async () => {
    vi.stubEnv("GEMINI_API_KEY", "");
    const request = vi.fn();
    vi.stubGlobal("fetch", request);
    await expect(listLLMModels()).rejects.toThrow("GEMINI_API_KEY");
    expect(request).not.toHaveBeenCalled();
  });

  it("uses secure cookies for HTTPS requests and lax cookies for local HTTP", () => {
    expect(COOKIE_NAME).toBe("app_session");
    expect(getSessionCookieOptions({ protocol: "https", headers: {} } as never)).toMatchObject({
      secure: true,
      httpOnly: true,
      sameSite: "none",
    });
    vi.stubEnv("NODE_ENV", "development");
    expect(getSessionCookieOptions({ protocol: "http", headers: {} } as never)).toMatchObject({
      secure: false,
      httpOnly: true,
      sameSite: "lax",
    });
  });

  it("signs and verifies JWT sessions using JWT_SECRET", async () => {
    vi.stubEnv("JWT_SECRET", "unit-test-signing-key-never-deployed");
    const token = await sdk.signSession({ openId: "user-test", name: "Test User" });
    expect(await sdk.verifySession(token)).toMatchObject({ openId: "user-test", name: "Test User" });
    vi.stubEnv("JWT_SECRET", "different-signing-key-never-deployed");
    expect(await sdk.verifySession(token)).toBeNull();
  });

  it("returns a local dev user when DISABLE_AUTH=true", async () => {
    vi.stubEnv("DISABLE_AUTH", "true");
    const user = await sdk.authenticateRequest({ headers: {} } as never);
    expect(user).toMatchObject({ openId: "local-dev-user", role: "admin" });
  });
});
