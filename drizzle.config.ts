import "dotenv/config";
import { defineConfig } from "drizzle-kit";

const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error("DATABASE_URL is required to run drizzle commands");
}

const url = new URL(connectionString);
const requiresSsl =
  url.hostname.includes("tidbcloud.com") ||
  url.searchParams.has("ssl") ||
  url.port === "4000";

export default defineConfig({
  schema: "./drizzle/schema.ts",
  out: "./drizzle",
  dialect: "mysql",
  dbCredentials: {
    host: url.hostname,
    port: url.port ? Number(url.port) : 3306,
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
    database: url.pathname.replace(/^\//, "") || "test",
    ...(requiresSsl ? { ssl: { minVersion: "TLSv1.2", rejectUnauthorized: true } } : {}),
  },
});


