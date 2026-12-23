import { eq } from "drizzle-orm";
import { drizzle, type MySql2Database } from "drizzle-orm/mysql2";
import mysql from "mysql2/promise";
import { InsertUser, users } from "../drizzle/schema";

let _db: MySql2Database | null = null;
let _pool: mysql.Pool | null = null;
let _warnedSysDb = false;

function buildMysqlPool(connectionString: string): mysql.Pool {
  const url = new URL(connectionString);
  const database = url.pathname.replace(/^\/+/, "");
  if (database === "sys" && !_warnedSysDb) {
    _warnedSysDb = true;
    console.warn(
      "[Database] WARNING: DATABASE_URL points to the MySQL system schema '/sys'. Change it to your application database (e.g., '/contextcore' or '/test') before running migrations."
    );
  }

  const requiresSsl =
    url.hostname.includes("tidbcloud.com") ||
    url.port === "4000" ||
    url.searchParams.has("ssl");

  return mysql.createPool({
    uri: connectionString,
    ...(requiresSsl ? { ssl: { minVersion: "TLSv1.2", rejectUnauthorized: true } } : {}),
    waitForConnections: true,
    connectionLimit: 5,
  });
}

// Lazily create the drizzle instance so local tooling can run without a DB.
export async function getDb() {
  if (!_db && process.env.DATABASE_URL) {
    try {
      _pool = buildMysqlPool(process.env.DATABASE_URL);
      _db = drizzle(_pool);
    } catch (error) {
      console.warn("[Database] Failed to connect:", error);
      _db = null;
      _pool = null;
    }
  }
  return _db;
}

export async function checkDbHealth(): Promise<{ status: "operational" | "unconfigured" | "error"; detail: string }> {
  if (!process.env.DATABASE_URL) {
    return { status: "unconfigured", detail: "DATABASE_URL is not set" };
  }
  try {
    const url = new URL(process.env.DATABASE_URL);
    if (url.pathname.replace(/^\/+/, "") === "sys") {
      return { status: "error", detail: "DATABASE_URL points to read-only '/sys' schema" };
    }
    if (!_pool) {
      _pool = buildMysqlPool(process.env.DATABASE_URL);
      _db = drizzle(_pool);
    }
    await _pool.query("SELECT 1");
    return { status: "operational", detail: "Connected" };
  } catch (error) {
    return { status: "error", detail: error instanceof Error ? error.message : String(error) };
  }
}

export async function upsertUser(user: InsertUser): Promise<void> {
  if (!user.openId) {
    throw new Error("User openId is required for upsert");
  }

  const db = await getDb();
  if (!db) {
    console.warn("[Database] Cannot upsert user: database not available");
    return;
  }

  try {
    const values: InsertUser = {
      openId: user.openId,
    };
    const updateSet: Record<string, unknown> = {};

    const textFields = ["name", "email", "loginMethod"] as const;
    type TextField = (typeof textFields)[number];

    const assignNullable = (field: TextField) => {
      const value = user[field];
      if (value === undefined) return;
      const normalized = value ?? null;
      values[field] = normalized;
      updateSet[field] = normalized;
    };

    textFields.forEach(assignNullable);

    if (user.lastSignedIn !== undefined) {
      values.lastSignedIn = user.lastSignedIn;
      updateSet.lastSignedIn = user.lastSignedIn;
    }
    if (user.role !== undefined) {
      values.role = user.role;
      updateSet.role = user.role;
    }

    if (!values.lastSignedIn) {
      values.lastSignedIn = new Date();
    }

    if (Object.keys(updateSet).length === 0) {
      updateSet.lastSignedIn = new Date();
    }

    await db.insert(users).values(values).onDuplicateKeyUpdate({
      set: updateSet,
    });
  } catch (error) {
    console.error("[Database] Failed to upsert user:", error);
    throw error;
  }
}

export async function getUserByOpenId(openId: string) {
  const db = await getDb();
  if (!db) {
    console.warn("[Database] Cannot get user: database not available");
    return undefined;
  }

  const result = await db.select().from(users).where(eq(users.openId, openId)).limit(1);

  return result.length > 0 ? result[0] : undefined;
}
