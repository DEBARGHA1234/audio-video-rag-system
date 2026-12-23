import "dotenv/config";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import express from "express";
import { createServer } from "http";
import { createExpressMiddleware } from "@trpc/server/adapters/express";
import { appRouter } from "../routers";
import { getSystemStatus, ingestUploadedFile } from "../workspace";
import { createContext } from "./context";
import { ENV } from "./env";
import { serveStatic, setupVite } from "./vite";

if (!process.env.NODE_ENV) {
  process.env.NODE_ENV = "development";
}

const MAX_UPLOAD_BYTES = 200 * 1024 * 1024; // 200 MB

function sanitizeFilename(raw: string): string {
  const base = path.basename(raw || "upload.bin").replace(/[\r\n\0<>:"/\\|?*]+/g, "_").trim();
  return base || "upload.bin";
}

function isAllowedOrigin(origin: string, extraOrigins: string[]): boolean {
  if (extraOrigins.includes(origin)) return true;
  try {
    const parsed = new URL(origin);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
    const host = parsed.hostname.toLowerCase();
    if (host === "localhost" || host === "127.0.0.1") return true;
    if (parsed.protocol === "https:" && host.endsWith(".vercel.app")) return true;
  } catch {
    return false;
  }
  return false;
}

async function startServer() {
  const app = express();
  const server = createServer(app);

  const extraOrigins = ENV.allowedOrigins
    .split(",")
    .map(origin => origin.trim().replace(/\/+$/, ""))
    .filter(Boolean);

  app.use((req, res, next) => {
    const origin = req.headers.origin;
    if (typeof origin === "string" && isAllowedOrigin(origin, extraOrigins)) {
      res.setHeader("Access-Control-Allow-Origin", origin);
      res.setHeader("Vary", "Origin");
      res.setHeader("Access-Control-Allow-Credentials", "true");
      res.setHeader("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS");
      const reqHeaders = req.headers["access-control-request-headers"];
      res.setHeader(
        "Access-Control-Allow-Headers",
        typeof reqHeaders === "string" && reqHeaders.trim()
          ? reqHeaders
          : "Content-Type, Authorization, X-File-Name, X-File-Mime, X-Session-Id"
      );
    }
    if (req.method === "OPTIONS") {
      res.status(204).end();
      return;
    }
    next();
  });

  // Raw binary streaming upload endpoint for audio, video, PDF, DOCX, and text files
  app.post("/api/upload", async (req, res) => {
    const rawName =
      (typeof req.query.name === "string" && req.query.name) ||
      (typeof req.headers["x-file-name"] === "string" && req.headers["x-file-name"]) ||
      "upload.bin";
    const fileName = sanitizeFilename(rawName);
    const mimeType =
      (typeof req.query.mimeType === "string" && req.query.mimeType) ||
      (typeof req.headers["x-file-mime"] === "string" && req.headers["x-file-mime"]) ||
      (typeof req.headers["content-type"] === "string" && req.headers["content-type"]) ||
      "application/octet-stream";
    const sessionId =
      (typeof req.query.sessionId === "string" && req.query.sessionId.trim()) ||
      (typeof req.headers["x-session-id"] === "string" && req.headers["x-session-id"].trim()) ||
      undefined;

    const tempPath = path.join(os.tmpdir(), `contextcore-upload-${crypto.randomUUID()}-${fileName}`);
    let bytesWritten = 0;

    try {
      await new Promise<void>((resolve, reject) => {
        const writeStream = fs.createWriteStream(tempPath);
        let aborted = false;

        req.on("data", (chunk: Buffer) => {
          bytesWritten += chunk.length;
          if (bytesWritten > MAX_UPLOAD_BYTES && !aborted) {
            aborted = true;
            writeStream.destroy();
            reject(new Error(`File exceeds maximum upload size of ${MAX_UPLOAD_BYTES / (1024 * 1024)} MB.`));
          }
        });
        req.on("error", err => {
          if (!aborted) {
            aborted = true;
            writeStream.destroy();
            reject(err);
          }
        });
        writeStream.on("error", err => {
          if (!aborted) {
            aborted = true;
            reject(err);
          }
        });
        writeStream.on("finish", () => {
          if (!aborted) resolve();
        });

        req.pipe(writeStream);
      });

      if (bytesWritten === 0) {
        res.status(400).json({ error: "Uploaded file is empty." });
        return;
      }

      const result = await ingestUploadedFile({
        filePath: tempPath,
        fileName,
        mimeType,
        size: bytesWritten,
        sessionId,
      });

      res.status(200).json(result);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error(`[Upload] Failed for "${fileName}":`, message);
      res.status(500).json({ error: message });
    } finally {
      await fsp.rm(tempPath, { force: true }).catch(() => {});
    }
  });

  // Configure body parser for JSON/tRPC routes
  app.use(express.json({ limit: "50mb" }));
  app.use(express.urlencoded({ limit: "50mb", extended: true }));

  app.get("/api/health", async (_req, res) => {
    try {
      const status = await getSystemStatus();
      res.json({ status: "ok", ...status });
    } catch (error) {
      res.status(500).json({
        status: "error",
        error: error instanceof Error ? error.message : String(error),
      });
    }
  });

  // tRPC API
  app.use(
    "/api/trpc",
    createExpressMiddleware({
      router: appRouter,
      createContext,
    })
  );

  // development mode uses Vite, production mode uses static files
  if (process.env.NODE_ENV !== "production") {
    await setupVite(app, server);
  } else {
    serveStatic(app);
  }

  const port = Number(ENV.port || "3000");
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Invalid PORT");
  server.on("error", error => {
    console.error("Server failed:", error.message);
    process.exit(1);
  });

  server.listen(port, "0.0.0.0", async () => {
    console.log(`Server listening on http://localhost:${port}`);
    const status = await getSystemStatus();
    console.log(
      `[Config] mode=${process.env.NODE_ENV} auth=${status.authDisabled ? "disabled (local dev)" : "enabled"} gemini=${status.geminiConfigured ? `ready (${status.geminiModel} / ${status.geminiEmbeddingModel})` : "MISSING"} supabase=${status.supabaseConfigured ? "configured" : "MISSING"} mysql=${status.database.status} (${status.database.detail}) ffmpeg=${status.ffmpegAvailable ? "installed" : "not installed (using direct Gemini video upload)"}`
    );
  });
}

startServer().catch(error => {
  console.error(error);
  process.exit(1);
});
