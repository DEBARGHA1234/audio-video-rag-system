import { execFile } from "node:child_process";
import fs from "node:fs";
import fsp from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import zlib from "node:zlib";
import type { SourceKind } from "@shared/types";
import { ENV } from "./env";

const execFileAsync = promisify(execFile);

const GEMINI_API_BASE = "https://generativelanguage.googleapis.com";

export const AUDIO_EXTENSIONS = new Set(["mp3", "wav", "m4a", "aac", "ogg", "flac", "opus", "weba"]);
export const VIDEO_EXTENSIONS = new Set(["mp4", "mov", "mkv", "avi", "mpeg", "mpg", "3gp", "webm", "m4v"]);
export const TEXT_EXTENSIONS = new Set(["txt", "md", "markdown", "csv", "json", "log", "tsv"]);

export interface TranscriptSegment {
  startSec: number;
  endSec: number;
  speaker?: string;
  text: string;
}

export interface ExtractionResult {
  text: string;
  kind: SourceKind;
  segments?: TranscriptSegment[];
  language?: string;
  durationSec?: number;
  transcriptionMethod?:
    | "gemini-files-api"
    | "gemini-files-api-after-ffmpeg"
    | "gemini-pdf"
    | "docx-xml"
    | "utf8"
    | "url-fetch"
    | "youtube-captions"
    | "youtube-ytdlp-gemini";
  ffmpegUsed: boolean;
}

export function formatTimestamp(seconds: number): string {
  const safe = Math.max(0, Math.floor(Number.isFinite(seconds) ? seconds : 0));
  const hrs = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  if (hrs > 0) {
    return `${String(hrs).padStart(2, "0")}:${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
  }
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

function requireGeminiApiKey(): string {
  const key = ENV.geminiApiKey.trim();
  if (!key) {
    throw new Error("GEMINI_API_KEY is not configured. Add it to your root .env file to enable transcription, PDF extraction, and RAG.");
  }
  return key;
}

let cachedFfmpegAvailable: boolean | null = null;

export async function isFfmpegAvailable(): Promise<boolean> {
  if (cachedFfmpegAvailable !== null) return cachedFfmpegAvailable;
  try {
    await execFileAsync("ffmpeg", ["-version"], { timeout: 5000 });
    cachedFfmpegAvailable = true;
  } catch {
    cachedFfmpegAvailable = false;
  }
  return cachedFfmpegAvailable;
}

export function resetFfmpegCache() {
  cachedFfmpegAvailable = null;
}

export function inferSourceKind(fileName: string, mimeType = ""): SourceKind {
  const ext = path.extname(fileName).replace(/^\./, "").toLowerCase();
  const normalizedMime = mimeType.toLowerCase();

  if (ext === "pdf" || normalizedMime === "application/pdf") return "PDF";
  if (ext === "docx" || normalizedMime.includes("wordprocessingml")) return "DOCX";
  if (ext === "md" || ext === "markdown") return "MD";
  if (ext === "csv" || normalizedMime === "text/csv") return "CSV";
  if (ext === "json" || normalizedMime === "application/json") return "JSON";
  if (VIDEO_EXTENSIONS.has(ext) || normalizedMime.startsWith("video/")) return "VIDEO";
  if (AUDIO_EXTENSIONS.has(ext) || normalizedMime.startsWith("audio/")) return "AUDIO";
  return "TXT";
}

export function resolveMimeType(fileName: string, providedMime?: string): string {
  const clean = providedMime?.split(";")[0]?.trim().toLowerCase();
  if (clean && clean !== "application/octet-stream") return clean;

  const ext = path.extname(fileName).replace(/^\./, "").toLowerCase();
  const map: Record<string, string> = {
    mp3: "audio/mpeg",
    wav: "audio/wav",
    m4a: "audio/mp4",
    aac: "audio/aac",
    ogg: "audio/ogg",
    flac: "audio/flac",
    opus: "audio/ogg",
    weba: "audio/webm",
    mp4: "video/mp4",
    mov: "video/quicktime",
    mkv: "video/x-matroska",
    avi: "video/x-msvideo",
    mpeg: "video/mpeg",
    mpg: "video/mpeg",
    "3gp": "video/3gpp",
    webm: "video/webm",
    m4v: "video/mp4",
    pdf: "application/pdf",
    docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    md: "text/markdown",
    markdown: "text/markdown",
    csv: "text/csv",
    json: "application/json",
    txt: "text/plain",
  };
  return map[ext] || "application/octet-stream";
}

function formatExecError(tool: string, error: unknown): string {
  const err = error as {
    code?: string | number;
    signal?: string;
    stdout?: string;
    stderr?: string;
    message?: string;
  };
  const parts: string[] = [`${tool} failed`];
  if (err.code !== undefined) parts.push(`exitCode=${String(err.code)}`);
  if (err.signal) parts.push(`signal=${err.signal}`);
  const stderr = typeof err.stderr === "string" ? err.stderr.trim() : "";
  const stdout = typeof err.stdout === "string" ? err.stdout.trim() : "";
  const message = typeof err.message === "string" ? err.message.trim() : String(error);
  if (stderr) parts.push(`stderr=${stderr}`);
  if (stdout) parts.push(`stdout=${stdout}`);
  if (!stderr && !stdout && message) parts.push(`message=${message}`);
  return parts.join(" | ");
}

function redactArgsForLog(args: string[]): string[] {
  const redacted: string[] = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--cookies" && i + 1 < args.length) {
      redacted.push("--cookies", "[redacted-temp-cookies]");
      i++;
      continue;
    }
    redacted.push(args[i]);
  }
  return redacted;
}

export async function extractAudioWithFfmpeg(inputPath: string): Promise<string> {
  const outputPath = path.join(os.tmpdir(), `contextcore-audio-${crypto.randomUUID()}.mp3`);
  try {
    await execFileAsync(
      "ffmpeg",
      ["-y", "-i", inputPath, "-vn", "-ac", "1", "-ar", "16000", "-b:a", "64k", outputPath],
      { timeout: 10 * 60 * 1000 }
    );
  } catch (error) {
    await fsp.rm(outputPath, { force: true }).catch(() => {});
    throw new Error(formatExecError("ffmpeg", error));
  }
  const stat = await fsp.stat(outputPath);
  if (stat.size === 0) {
    await fsp.rm(outputPath, { force: true });
    throw new Error("ffmpeg extracted an empty audio file.");
  }
  return outputPath;
}

interface GeminiUploadedFile {
  name: string;
  uri: string;
  mimeType: string;
  state: "PROCESSING" | "ACTIVE" | "FAILED" | string;
  error?: { message?: string };
}

async function uploadFileToGemini(filePath: string, mimeType: string, displayName: string): Promise<GeminiUploadedFile> {
  const apiKey = requireGeminiApiKey();
  const stat = await fsp.stat(filePath);
  if (stat.size === 0) {
    throw new Error(`Cannot upload empty file: ${displayName}`);
  }

  const startResp = await fetch(
    `${GEMINI_API_BASE}/upload/v1beta/files?key=${encodeURIComponent(apiKey)}`,
    {
      method: "POST",
      headers: {
        "X-Goog-Upload-Protocol": "resumable",
        "X-Goog-Upload-Command": "start",
        "X-Goog-Upload-Header-Content-Length": String(stat.size),
        "X-Goog-Upload-Header-Content-Type": mimeType,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ file: { display_name: displayName } }),
    }
  );

  if (!startResp.ok) {
    const detail = await startResp.text().catch(() => "");
    throw new Error(`Gemini Files upload init failed (${startResp.status}): ${detail || startResp.statusText}`);
  }

  const uploadUrl = startResp.headers.get("x-goog-upload-url");
  if (!uploadUrl) {
    throw new Error("Gemini Files API did not return an upload URL.");
  }

  const fileStream = fs.createReadStream(filePath);
  const uploadResp = await fetch(uploadUrl, {
    method: "POST",
    headers: {
      "Content-Length": String(stat.size),
      "X-Goog-Upload-Offset": "0",
      "X-Goog-Upload-Command": "upload, finalize",
    },
    body: fileStream as unknown as BodyInit,
    // Required by Node.js undici when streaming a request body
    duplex: "half",
  } as RequestInit);

  if (!uploadResp.ok) {
    const detail = await uploadResp.text().catch(() => "");
    throw new Error(`Gemini Files upload failed (${uploadResp.status}): ${detail || uploadResp.statusText}`);
  }

  const uploadedPayload = (await uploadResp.json()) as { file?: GeminiUploadedFile };
  let file = uploadedPayload.file;
  if (!file?.name || !file?.uri) {
    throw new Error("Gemini Files API returned invalid file metadata.");
  }

  // Wait for large audio/video files to finish processing server-side
  const deadline = Date.now() + 5 * 60 * 1000;
  while (file.state === "PROCESSING") {
    if (Date.now() > deadline) {
      throw new Error(`Timed out waiting for Gemini to process ${displayName}.`);
    }
    await new Promise(resolve => setTimeout(resolve, 2500));
    const pollResp = await fetch(
      `${GEMINI_API_BASE}/v1beta/${file.name}?key=${encodeURIComponent(apiKey)}`
    );
    if (!pollResp.ok) {
      const detail = await pollResp.text().catch(() => "");
      throw new Error(`Gemini file status check failed (${pollResp.status}): ${detail || pollResp.statusText}`);
    }
    file = (await pollResp.json()) as GeminiUploadedFile;
  }

  if (file.state === "FAILED") {
    throw new Error(`Gemini failed to process ${displayName}: ${file.error?.message || "unknown error"}`);
  }

  return file;
}

async function deleteGeminiFile(fileName: string): Promise<void> {
  const apiKey = ENV.geminiApiKey.trim();
  if (!apiKey || !fileName) return;
  try {
    await fetch(
      `${GEMINI_API_BASE}/v1beta/${fileName}?key=${encodeURIComponent(apiKey)}`,
      { method: "DELETE" }
    );
  } catch (error) {
    console.warn(`[Media] Failed to delete temporary Gemini file ${fileName}:`, error);
  }
}

function parseJsonObjectFromText<T>(raw: string): T {
  const trimmed = raw.trim();
  try {
    return JSON.parse(trimmed) as T;
  } catch {
    const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (fenced) {
      return JSON.parse(fenced[1].trim()) as T;
    }
    const firstBrace = trimmed.indexOf("{");
    const lastBrace = trimmed.lastIndexOf("}");
    if (firstBrace !== -1 && lastBrace > firstBrace) {
      return JSON.parse(trimmed.slice(firstBrace, lastBrace + 1)) as T;
    }
    throw new Error("Model did not return valid JSON.");
  }
}

export async function transcribeMediaFile(
  filePath: string,
  fileName: string,
  mimeType: string,
  kind: "AUDIO" | "VIDEO"
): Promise<ExtractionResult> {
  requireGeminiApiKey();

  let targetPath = filePath;
  let targetMime = mimeType;
  let tempAudioPath: string | null = null;
  let ffmpegUsed = false;

  if (kind === "VIDEO" && (await isFfmpegAvailable())) {
    try {
      tempAudioPath = await extractAudioWithFfmpeg(filePath);
      targetPath = tempAudioPath;
      targetMime = "audio/mpeg";
      ffmpegUsed = true;
    } catch (error) {
      console.warn(
        `[Media] ffmpeg audio extraction failed for ${fileName}; uploading original video directly to Gemini:`,
        error instanceof Error ? error.message : error
      );
    }
  }

  let uploaded: GeminiUploadedFile | null = null;
  try {
    uploaded = await uploadFileToGemini(targetPath, targetMime, fileName);
    const apiKey = requireGeminiApiKey();
    const model = ENV.geminiModel;

    const prompt = [
      "Transcribe the spoken content of this media file accurately and verbatim.",
      "Return ONLY valid JSON matching this exact schema:",
      "{",
      '  "language": "ISO language code or name",',
      '  "durationSec": number,',
      '  "transcript": "full plain-text transcript",',
      '  "segments": [',
      '    { "startSec": number, "endSec": number, "speaker": "optional speaker label", "text": "spoken words" }',
      "  ]",
      "}",
      "Rules:",
      "- Use accurate startSec and endSec timestamps in seconds.",
      "- Do NOT summarize, omit, or invent content that is not actually spoken in the file.",
      "- If there is no intelligible speech in the file, return transcript as an empty string and segments as an empty array.",
    ].join("\n");

    const resp = await fetch(
      `${GEMINI_API_BASE}/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          contents: [
            {
              role: "user",
              parts: [
                { file_data: { mime_type: uploaded.mimeType || targetMime, file_uri: uploaded.uri } },
                { text: prompt },
              ],
            },
          ],
          generationConfig: {
            temperature: 0,
            responseMimeType: "application/json",
          },
        }),
      }
    );

    if (!resp.ok) {
      const detail = await resp.text().catch(() => "");
      throw new Error(`Gemini transcription failed (${resp.status}): ${detail || resp.statusText}`);
    }

    const result = (await resp.json()) as {
      candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
      error?: { message?: string };
    };

    if (result.error?.message) {
      throw new Error(`Gemini transcription error: ${result.error.message}`);
    }

    const rawText = result.candidates?.[0]?.content?.parts?.map(part => part.text ?? "").join("") ?? "";
    if (!rawText.trim()) {
      throw new Error("Gemini returned an empty response while transcribing the media file.");
    }

    const parsed = parseJsonObjectFromText<{
      language?: string;
      durationSec?: number;
      transcript?: string;
      segments?: Array<{ startSec?: number; endSec?: number; speaker?: string; text?: string }>;
    }>(rawText);

    const segments: TranscriptSegment[] = (parsed.segments ?? [])
      .filter(seg => typeof seg.text === "string" && seg.text.trim().length > 0)
      .map(seg => ({
        startSec: Number.isFinite(Number(seg.startSec)) ? Math.max(0, Number(seg.startSec)) : 0,
        endSec: Number.isFinite(Number(seg.endSec)) ? Math.max(0, Number(seg.endSec)) : 0,
        ...(seg.speaker && seg.speaker.trim() ? { speaker: seg.speaker.trim() } : {}),
        text: seg.text!.trim(),
      }));

    const transcript =
      (parsed.transcript?.trim() || segments.map(seg => seg.text).join(" ").trim());

    if (!transcript) {
      throw new Error(`No intelligible speech was detected in "${fileName}".`);
    }

    return {
      text: transcript,
      kind,
      segments,
      language: parsed.language?.trim() || undefined,
      durationSec: Number.isFinite(Number(parsed.durationSec)) ? Number(parsed.durationSec) : undefined,
      transcriptionMethod: ffmpegUsed ? "gemini-files-api-after-ffmpeg" : "gemini-files-api",
      ffmpegUsed,
    };
  } finally {
    if (uploaded?.name) {
      await deleteGeminiFile(uploaded.name);
    }
    if (tempAudioPath) {
      await fsp.rm(tempAudioPath, { force: true });
    }
  }
}

export async function extractPdfText(filePath: string, fileName: string): Promise<ExtractionResult> {
  requireGeminiApiKey();
  let uploaded: GeminiUploadedFile | null = null;
  try {
    uploaded = await uploadFileToGemini(filePath, "application/pdf", fileName);
    const apiKey = requireGeminiApiKey();
    const model = ENV.geminiModel;

    const resp = await fetch(
      `${GEMINI_API_BASE}/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          contents: [
            {
              role: "user",
              parts: [
                { file_data: { mime_type: "application/pdf", file_uri: uploaded.uri } },
                {
                  text: "Extract ALL readable text from this PDF document verbatim. Preserve headings, paragraphs, bullet lists, and table cell values as clean plain text. Do not summarize or add commentary.",
                },
              ],
            },
          ],
          generationConfig: { temperature: 0 },
        }),
      }
    );

    if (!resp.ok) {
      const detail = await resp.text().catch(() => "");
      throw new Error(`Gemini PDF extraction failed (${resp.status}): ${detail || resp.statusText}`);
    }

    const result = (await resp.json()) as {
      candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
    };
    const text = result.candidates?.[0]?.content?.parts?.map(part => part.text ?? "").join("").trim() ?? "";
    if (!text) {
      throw new Error(`No readable text could be extracted from PDF "${fileName}".`);
    }

    return {
      text,
      kind: "PDF",
      transcriptionMethod: "gemini-pdf",
      ffmpegUsed: false,
    };
  } finally {
    if (uploaded?.name) {
      await deleteGeminiFile(uploaded.name);
    }
  }
}

function decodeXmlEntities(input: string): string {
  return input
    .replaceAll("&amp;", "&")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&apos;", "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_m, dec) => String.fromCodePoint(parseInt(dec, 10)));
}

function readZipEntry(zipBuffer: Buffer, entryName: string): Buffer | null {
  // Locate End of Central Directory (EOCD) record
  let eocdOffset = -1;
  const minOffset = Math.max(0, zipBuffer.length - 65557);
  for (let i = zipBuffer.length - 22; i >= minOffset; i--) {
    if (zipBuffer.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset === -1) {
    throw new Error("Invalid DOCX archive: missing End of Central Directory record.");
  }

  const cdOffset = zipBuffer.readUInt32LE(eocdOffset + 16);
  const entryCount = zipBuffer.readUInt16LE(eocdOffset + 10);
  let offset = cdOffset;

  for (let i = 0; i < entryCount; i++) {
    if (offset + 46 > zipBuffer.length || zipBuffer.readUInt32LE(offset) !== 0x02014b50) {
      break;
    }
    const compression = zipBuffer.readUInt16LE(offset + 10);
    const compressedSize = zipBuffer.readUInt32LE(offset + 20);
    const nameLen = zipBuffer.readUInt16LE(offset + 28);
    const extraLen = zipBuffer.readUInt16LE(offset + 30);
    const commentLen = zipBuffer.readUInt16LE(offset + 32);
    const localHeaderOffset = zipBuffer.readUInt32LE(offset + 42);
    const name = zipBuffer.subarray(offset + 46, offset + 46 + nameLen).toString("utf8");

    if (name === entryName) {
      if (localHeaderOffset + 30 > zipBuffer.length || zipBuffer.readUInt32LE(localHeaderOffset) !== 0x04034b50) {
        throw new Error(`Invalid DOCX archive: corrupt local header for ${entryName}.`);
      }
      const localNameLen = zipBuffer.readUInt16LE(localHeaderOffset + 26);
      const localExtraLen = zipBuffer.readUInt16LE(localHeaderOffset + 28);
      const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
      const compressed = zipBuffer.subarray(dataStart, dataStart + compressedSize);
      if (compression === 0) return compressed;
      if (compression === 8) return zlib.inflateRawSync(compressed);
      throw new Error(`Unsupported compression method (${compression}) in DOCX file.`);
    }

    offset += 46 + nameLen + extraLen + commentLen;
  }

  return null;
}

export async function extractDocxText(filePath: string, fileName: string): Promise<ExtractionResult> {
  const buffer = await fsp.readFile(filePath);
  const xmlBuf = readZipEntry(buffer, "word/document.xml");
  if (!xmlBuf) {
    throw new Error(`DOCX file "${fileName}" does not contain word/document.xml.`);
  }
  const xml = xmlBuf.toString("utf8");
  const withBreaks = xml
    .replace(/<\/w:p>/g, "\n")
    .replace(/<w:tab\/>/g, "\t")
    .replace(/<w:br\s*\/?>/g, "\n")
    .replace(/<[^>]+>/g, "");
  const text = decodeXmlEntities(withBreaks)
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  if (!text) {
    throw new Error(`No readable text found in DOCX file "${fileName}".`);
  }

  return {
    text,
    kind: "DOCX",
    transcriptionMethod: "docx-xml",
    ffmpegUsed: false,
  };
}

function isBlockedHostname(hostname: string): boolean {
  const lower = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (lower === "localhost" || lower.endsWith(".localhost") || lower.endsWith(".local")) return true;
  if (lower === "::1" || lower === "0.0.0.0") return true;
  if (net.isIPv4(lower)) {
    const parts = lower.split(".").map(Number);
    if (parts[0] === 10 || parts[0] === 127 || parts[0] === 0) return true;
    if (parts[0] === 169 && parts[1] === 254) return true;
    if (parts[0] === 192 && parts[1] === 168) return true;
    if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return true;
  }
  return false;
}

export function extractYouTubeVideoId(rawUrl: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;

  const host = parsed.hostname.toLowerCase().replace(/^(www|m|music)\./, "");
  let candidate: string | null = null;

  if (host === "youtu.be") {
    candidate = parsed.pathname.split("/").filter(Boolean)[0] ?? null;
  } else if (host === "youtube.com" || host === "youtube-nocookie.com") {
    const parts = parsed.pathname.split("/").filter(Boolean);
    if (parts[0] === "watch") {
      candidate = parsed.searchParams.get("v");
    } else if (["shorts", "embed", "live", "v"].includes(parts[0] ?? "")) {
      candidate = parts[1] ?? null;
    }
  }

  return candidate && /^[a-zA-Z0-9_-]{11}$/.test(candidate) ? candidate : null;
}

async function checkYtDlpStatus(): Promise<{ available: boolean; error?: string; code?: string | number }> {
  try {
    await execFileAsync("yt-dlp", ["--version"], { timeout: 5000 });
    return { available: true };
  } catch (error) {
    const err = error as { code?: string | number };
    return {
      available: false,
      code: err.code,
      error: formatExecError("yt-dlp", error),
    };
  }
}

export async function isYtDlpAvailable(): Promise<boolean> {
  const status = await checkYtDlpStatus();
  return status.available;
}

interface YouTubeCaptionTrack {
  baseUrl?: string;
  languageCode?: string;
  kind?: string;
  name?: { simpleText?: string };
}

interface YouTubePlayerResponse {
  videoDetails?: {
    title?: string;
    lengthSeconds?: string;
  };
  captions?: {
    playerCaptionsTracklistRenderer?: {
      captionTracks?: YouTubeCaptionTrack[];
    };
  };
}

function pickBestCaptionTrack(tracks: YouTubeCaptionTrack[]): YouTubeCaptionTrack | null {
  const usable = tracks.filter(t => typeof t.baseUrl === "string" && t.baseUrl.length > 0);
  if (usable.length === 0) return null;
  const isEnglish = (t: YouTubeCaptionTrack) =>
    typeof t.languageCode === "string" && (t.languageCode === "en" || t.languageCode.startsWith("en-"));

  return (
    usable.find(t => isEnglish(t) && t.kind !== "asr") ??
    usable.find(t => isEnglish(t)) ??
    usable.find(t => t.kind !== "asr") ??
    usable[0]
  );
}

export function parseYouTubeCaptionBody(body: string): { text: string; segments: TranscriptSegment[] } {
  const trimmed = body.trim();
  if (!trimmed) return { text: "", segments: [] };

  const segments: TranscriptSegment[] = [];

  if (trimmed.startsWith("{")) {
    const parsed = JSON.parse(trimmed) as {
      events?: Array<{
        tStartMs?: number;
        dDurationMs?: number;
        segs?: Array<{ utf8?: string }>;
      }>;
    };
    for (const ev of parsed.events ?? []) {
      const rawLine = (ev.segs ?? []).map(seg => seg.utf8 ?? "").join("");
      const text = decodeXmlEntities(rawLine).replace(/\s+/g, " ").trim();
      if (!text) continue;
      const startSec = Math.max(0, (ev.tStartMs ?? 0) / 1000);
      const durationSec = Math.max(0, (ev.dDurationMs ?? 0) / 1000);
      segments.push({
        startSec,
        endSec: durationSec > 0 ? startSec + durationSec : startSec,
        text,
      });
    }
  } else {
    const regex = /<text\s+([^>]*)>([\s\S]*?)<\/text>/gi;
    let match: RegExpExecArray | null;
    while ((match = regex.exec(trimmed)) !== null) {
      const attrs = match[1];
      const startMatch = attrs.match(/start="([^"]+)"/i);
      const durMatch = attrs.match(/dur="([^"]+)"/i);
      const text = decodeXmlEntities(match[2].replace(/<[^>]+>/g, ""))
        .replace(/\s+/g, " ")
        .trim();
      if (!text) continue;
      const startSec = Math.max(0, Number(startMatch?.[1] ?? 0) || 0);
      const durSec = Math.max(0, Number(durMatch?.[1] ?? 0) || 0);
      segments.push({
        startSec,
        endSec: durSec > 0 ? startSec + durSec : startSec,
        text,
      });
    }
  }

  return {
    text: segments.map(s => s.text).join(" ").replace(/\s+/g, " ").trim(),
    segments,
  };
}

function extractBalancedJsonObject(source: string, marker: string): string | null {
  const markerIdx = source.indexOf(marker);
  if (markerIdx === -1) return null;
  const start = source.indexOf("{", markerIdx);
  if (start === -1) return null;

  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < source.length; i++) {
    const ch = source[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
    } else if (ch === "{") {
      depth++;
    } else if (ch === "}") {
      depth--;
      if (depth === 0) {
        return source.slice(start, i + 1);
      }
    }
  }
  return null;
}

async function fetchPlayerResponseFromInnerTube(videoId: string): Promise<YouTubePlayerResponse | null> {
  const resp = await fetch("https://www.youtube.com/youtubei/v1/player?prettyPrint=false", {
    method: "POST",
    signal: AbortSignal.timeout(15_000),
    headers: {
      "Content-Type": "application/json",
      "User-Agent": "com.google.android.youtube/20.10.38 (Linux; U; Android 14) gzip",
    },
    body: JSON.stringify({
      videoId,
      context: {
        client: {
          clientName: "ANDROID",
          clientVersion: "20.10.38",
          hl: "en",
          gl: "US",
        },
      },
    }),
  });
  if (!resp.ok) return null;
  return (await resp.json()) as YouTubePlayerResponse;
}

async function fetchPlayerResponseFromWatchPage(videoId: string): Promise<YouTubePlayerResponse | null> {
  const resp = await fetch(`https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}&hl=en`, {
    signal: AbortSignal.timeout(15_000),
    headers: {
      "User-Agent":
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
      "Accept-Language": "en-US,en;q=0.9",
    },
  });
  if (!resp.ok) return null;
  const html = await resp.text();
  const jsonText =
    extractBalancedJsonObject(html, "ytInitialPlayerResponse =") ??
    extractBalancedJsonObject(html, "var ytInitialPlayerResponse =");
  if (!jsonText) return null;
  try {
    return JSON.parse(jsonText) as YouTubePlayerResponse;
  } catch {
    return null;
  }
}

async function fetchYouTubeCaptions(videoId: string): Promise<{
  title: string;
  text: string;
  segments: TranscriptSegment[];
  language?: string;
  durationSec?: number;
}> {
  let player: YouTubePlayerResponse | null = null;
  let tracks: YouTubeCaptionTrack[] = [];

  try {
    player = await fetchPlayerResponseFromInnerTube(videoId);
    tracks = player?.captions?.playerCaptionsTracklistRenderer?.captionTracks ?? [];
  } catch (err) {
    console.warn(`[YouTube] InnerTube player fetch failed for ${videoId}:`, err instanceof Error ? err.message : err);
  }

  if (tracks.length === 0) {
    const watchPlayer = await fetchPlayerResponseFromWatchPage(videoId);
    if (watchPlayer) {
      player = watchPlayer;
      tracks = watchPlayer.captions?.playerCaptionsTracklistRenderer?.captionTracks ?? [];
    }
  }

  const title = player?.videoDetails?.title?.trim() || `YouTube video (${videoId})`;
  const durationSec = player?.videoDetails?.lengthSeconds
    ? Number(player.videoDetails.lengthSeconds)
    : undefined;

  const track = pickBestCaptionTrack(tracks);
  if (!track?.baseUrl) {
    throw new Error(`No caption tracks available for YouTube video "${title}" (${videoId}).`);
  }

  const json3Url = track.baseUrl.includes("fmt=")
    ? track.baseUrl
    : `${track.baseUrl}&fmt=json3`;

  let parsed: { text: string; segments: TranscriptSegment[] } = { text: "", segments: [] };
  const jsonResp = await fetch(json3Url, {
    signal: AbortSignal.timeout(15_000),
    headers: { "User-Agent": "Mozilla/5.0" },
  });
  if (jsonResp.ok) {
    const body = await jsonResp.text();
    if (body.trim()) {
      parsed = parseYouTubeCaptionBody(body);
    }
  }

  if (!parsed.text) {
    const xmlResp = await fetch(track.baseUrl, {
      signal: AbortSignal.timeout(15_000),
      headers: { "User-Agent": "Mozilla/5.0" },
    });
    if (xmlResp.ok) {
      const body = await xmlResp.text();
      if (body.trim()) {
        parsed = parseYouTubeCaptionBody(body);
      }
    }
  }

  if (!parsed.text) {
    throw new Error(`Caption track for "${title}" (${videoId}) returned empty transcript text.`);
  }

  return {
    title,
    text: parsed.text,
    segments: parsed.segments,
    language: track.languageCode,
    durationSec: Number.isFinite(durationSec) ? durationSec : undefined,
  };
}

async function downloadYouTubeAudioWithYtDlp(videoId: string): Promise<{
  filePath: string;
  tempDir: string;
  mimeType: string;
  ffmpegUsed: boolean;
}> {
  const ffmpegAvailable = await isFfmpegAvailable();
  const tempDir = path.join(os.tmpdir(), `contextcore-yt-${crypto.randomUUID()}`);
  await fsp.mkdir(tempDir, { recursive: true });
  const outputTemplate = path.join(tempDir, "audio.%(ext)s");
  const watchUrl = `https://www.youtube.com/watch?v=${videoId}`;

  const envCookies = process.env.YTDLP_COOKIES_PATH?.trim();
  const sourceCookiesPath =
    envCookies && fs.existsSync(envCookies)
      ? envCookies
      : fs.existsSync("/etc/secrets/cookies.txt")
        ? "/etc/secrets/cookies.txt"
        : null;

  let tempCookiesPath: string | null = null;
  try {
    if (sourceCookiesPath) {
      tempCookiesPath = path.join(os.tmpdir(), `contextcore-cookies-${crypto.randomUUID()}.txt`);
      await fsp.copyFile(sourceCookiesPath, tempCookiesPath);
      console.info(`[YouTube] Copied cookies from ${sourceCookiesPath} to writable temp file.`);
    } else {
      console.info("[YouTube] No yt-dlp cookies file found; proceeding without --cookies.");
    }

    const buildArgs = (formatSelector: string, extraArgs: string[] = []) => [
      "--no-playlist",
      "--no-warnings",
      ...(tempCookiesPath ? ["--cookies", tempCookiesPath] : []),
      ...extraArgs,
      "-f",
      formatSelector,
      "-o",
      outputTemplate,
      ...(ffmpegAvailable ? ["-x", "--audio-format", "mp3", "--audio-quality", "5"] : []),
      watchUrl,
    ];

    const runYtDlp = async (label: string, args: string[]) => {
      console.info(`[YouTube] Executing (${label}): yt-dlp ${redactArgsForLog(args).join(" ")}`);
      await execFileAsync("yt-dlp", args, { timeout: 5 * 60 * 1000 });
    };

    try {
      await runYtDlp("primary", buildArgs("bestaudio[ext=m4a]/bestaudio/best"));
    } catch (firstError) {
      const firstFormatted = formatExecError("yt-dlp", firstError);
      const errText = [
        firstError instanceof Error ? firstError.message : String(firstError),
        (firstError as { stderr?: string }).stderr ?? "",
        (firstError as { stdout?: string }).stdout ?? "",
      ].join("\n");
      if (!errText.includes("Requested format is not available")) {
        throw new Error(firstFormatted);
      }
      console.warn(
        `[YouTube] yt-dlp format unavailable for ${videoId} (${firstFormatted}); retrying with web_safari,mweb extractor client and bv*+ba/best fallback.`
      );
      try {
        await runYtDlp(
          "fallback-web_safari-mweb",
          buildArgs("bestaudio[ext=m4a]/bestaudio/bv*+ba/best", [
            "--extractor-args",
            "youtube:player_client=web_safari,mweb",
          ])
        );
      } catch (retryError) {
        throw new Error(
          `${formatExecError("yt-dlp (fallback)", retryError)} | firstAttempt=${firstFormatted}`
        );
      }
    }

    const files = await fsp.readdir(tempDir);
    const downloaded = files.find(f => f.startsWith("audio."));
    if (!downloaded) {
      throw new Error(`yt-dlp completed but did not produce an audio file in ${tempDir} (files: ${files.join(", ") || "none"}).`);
    }
    const filePath = path.join(tempDir, downloaded);
    const stat = await fsp.stat(filePath);
    if (stat.size === 0) {
      throw new Error("yt-dlp downloaded an empty audio file.");
    }
    return {
      filePath,
      tempDir,
      mimeType: resolveMimeType(downloaded),
      ffmpegUsed: ffmpegAvailable,
    };
  } catch (error) {
    await fsp.rm(tempDir, { recursive: true, force: true }).catch(() => {});
    throw error;
  } finally {
    if (tempCookiesPath) {
      await fsp.rm(tempCookiesPath, { force: true }).catch(() => {});
    }
  }
}

export async function fetchYouTubeTranscript(rawUrl: string): Promise<ExtractionResult & { title: string; videoId: string }> {
  const videoId = extractYouTubeVideoId(rawUrl);
  if (!videoId) {
    throw new Error(`Not a valid YouTube URL: ${rawUrl}`);
  }

  let captionError: string | null = null;
  let fallbackTitle = `YouTube video (${videoId})`;

  try {
    const captions = await fetchYouTubeCaptions(videoId);
    fallbackTitle = captions.title || fallbackTitle;
    if (captions.text.length >= 40) {
      console.info(
        `[YouTube] Fetched captions for "${fallbackTitle}" (${videoId}): ${captions.text.length} chars, ${captions.segments.length} segments.`
      );
      return {
        title: fallbackTitle,
        videoId,
        text: captions.text,
        kind: "VIDEO",
        segments: captions.segments,
        language: captions.language,
        durationSec: captions.durationSec,
        transcriptionMethod: "youtube-captions",
        ffmpegUsed: false,
      };
    }
    captionError = `Caption text was too short (${captions.text.length} chars) to be a real transcript.`;
    console.warn(`[YouTube] Captions insufficient for ${videoId}: ${captionError} Attempting yt-dlp audio fallback.`);
  } catch (err) {
    captionError = err instanceof Error ? err.message : String(err);
    console.warn(`[YouTube] Captions unavailable for ${videoId}: ${captionError} Attempting yt-dlp audio fallback.`);
  }

  const ytDlpStatus = await checkYtDlpStatus();
  if (!ytDlpStatus.available) {
    const missingBinary = ytDlpStatus.code === "ENOENT";
    throw new Error(
      `Could not extract transcript for YouTube video "${fallbackTitle}" (${videoId}). ` +
        `Captions failed (${captionError}). ` +
        (missingBinary
          ? `yt-dlp binary not found in PATH (${ytDlpStatus.error}). Install yt-dlp (and optionally ffmpeg).`
          : `yt-dlp check failed: ${ytDlpStatus.error}.`)
    );
  }

  console.info(`[YouTube] Downloading audio with yt-dlp for "${fallbackTitle}" (${videoId})...`);
  let downloaded: { filePath: string; tempDir: string; mimeType: string; ffmpegUsed: boolean };
  try {
    downloaded = await downloadYouTubeAudioWithYtDlp(videoId);
  } catch (downloadErr) {
    const detail = downloadErr instanceof Error ? downloadErr.message : String(downloadErr);
    throw new Error(
      `Could not extract transcript for YouTube video "${fallbackTitle}" (${videoId}). ` +
        `Captions failed (${captionError}). Audio fallback failed: ${detail}`
    );
  }
  try {
    const transcribed = await transcribeMediaFile(
      downloaded.filePath,
      `${fallbackTitle}.mp3`,
      downloaded.mimeType,
      "AUDIO"
    );
    if (!transcribed.text || transcribed.text.trim().length < 20) {
      throw new Error(`Audio transcription returned insufficient text (${transcribed.text?.length ?? 0} chars).`);
    }
    return {
      ...transcribed,
      title: fallbackTitle,
      videoId,
      kind: "VIDEO",
      transcriptionMethod: "youtube-ytdlp-gemini",
      ffmpegUsed: downloaded.ffmpegUsed || transcribed.ffmpegUsed,
    };
  } finally {
    await fsp.rm(downloaded.tempDir, { recursive: true, force: true }).catch(() => {});
  }
}

export async function fetchUrlText(rawUrl: string): Promise<{ title: string; text: string }> {
  if (extractYouTubeVideoId(rawUrl)) {
    throw new Error("YouTube URLs must be ingested via fetchYouTubeTranscript() to retrieve the actual video transcript.");
  }

  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error(`Invalid URL: ${rawUrl}`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`Unsupported URL protocol "${parsed.protocol}". Only http and https are allowed.`);
  }
  if (isBlockedHostname(parsed.hostname)) {
    throw new Error(`Fetching local or private network URLs is not allowed: ${parsed.hostname}`);
  }

  const resp = await fetch(parsed.toString(), {
    signal: AbortSignal.timeout(15_000),
    headers: { "User-Agent": "ContextCore-RAG/1.0" },
  });
  if (!resp.ok) {
    throw new Error(`Failed to fetch URL (${resp.status} ${resp.statusText}): ${rawUrl}`);
  }

  const contentType = (resp.headers.get("content-type") || "").toLowerCase();
  const body = await resp.text();
  if (!body.trim()) {
    throw new Error(`URL returned empty content: ${rawUrl}`);
  }

  if (contentType.includes("text/plain") || contentType.includes("application/json") || contentType.includes("text/markdown") || contentType.includes("text/csv")) {
    return { title: parsed.hostname + parsed.pathname, text: body.trim() };
  }

  const titleMatch = body.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const title = titleMatch ? decodeXmlEntities(titleMatch[1].replace(/<[^>]+>/g, "").trim()) : parsed.hostname;
  const cleaned = decodeXmlEntities(
    body
      .replace(/<script[\s\S]*?<\/script>/gi, " ")
      .replace(/<style[\s\S]*?<\/style>/gi, " ")
      .replace(/<noscript[\s\S]*?<\/noscript>/gi, " ")
      .replace(/<\/(p|div|li|h[1-6]|tr|br|section|article)>/gi, "\n")
      .replace(/<[^>]+>/g, " ")
  )
    .replace(/[ \t]+/g, " ")
    .replace(/\n[ \t]+/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  if (!cleaned) {
    throw new Error(`No readable text could be extracted from ${rawUrl}`);
  }

  return { title: title || parsed.hostname, text: cleaned };
}

export async function extractTextFromFile(
  filePath: string,
  fileName: string,
  mimeType: string
): Promise<ExtractionResult> {
  const kind = inferSourceKind(fileName, mimeType);
  const resolvedMime = resolveMimeType(fileName, mimeType);

  if (kind === "AUDIO" || kind === "VIDEO") {
    return transcribeMediaFile(filePath, fileName, resolvedMime, kind);
  }
  if (kind === "PDF") {
    return extractPdfText(filePath, fileName);
  }
  if (kind === "DOCX") {
    return extractDocxText(filePath, fileName);
  }

  const text = (await fsp.readFile(filePath, "utf8")).trim();
  if (!text) {
    throw new Error(`File "${fileName}" is empty.`);
  }
  return {
    text,
    kind,
    transcriptionMethod: "utf8",
    ffmpegUsed: false,
  };
}
