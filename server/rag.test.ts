import { afterEach, describe, expect, it, vi } from "vitest";
import {
  extractYouTubeVideoId,
  formatTimestamp,
  inferSourceKind,
  parseYouTubeCaptionBody,
  resolveMimeType,
} from "./_core/media";
import {
  callGeminiGenerateContentWithRetry,
  chunkPlainText,
  chunkTranscriptSegments,
  computeBackoffDelayMs,
  cosineSimilarity,
  isGeminiUnavailable,
  isRetryableGeminiError,
  parseStoredEmbedding,
  runWithConcurrency,
} from "./_core/rag";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("media helpers", () => {
  it("formats timestamps accurately", () => {
    expect(formatTimestamp(0)).toBe("00:00");
    expect(formatTimestamp(65)).toBe("01:05");
    expect(formatTimestamp(3661)).toBe("01:01:01");
  });

  it("infers audio, video, and document kinds properly", () => {
    expect(inferSourceKind("meeting.mp4", "video/mp4")).toBe("VIDEO");
    expect(inferSourceKind("interview.mov")).toBe("VIDEO");
    expect(inferSourceKind("podcast.mp3", "audio/mpeg")).toBe("AUDIO");
    expect(inferSourceKind("voice.m4a")).toBe("AUDIO");
    expect(inferSourceKind("report.pdf")).toBe("PDF");
    expect(inferSourceKind("notes.docx")).toBe("DOCX");
    expect(inferSourceKind("data.csv")).toBe("CSV");
    expect(resolveMimeType("clip.mp4")).toBe("video/mp4");
    expect(resolveMimeType("call.wav")).toBe("audio/wav");
  });

  it("extracts YouTube video IDs from common URL formats", () => {
    expect(extractYouTubeVideoId("https://www.youtube.com/watch?v=dQw4w9WgXcQ")).toBe("dQw4w9WgXcQ");
    expect(extractYouTubeVideoId("https://youtu.be/dQw4w9WgXcQ?t=42")).toBe("dQw4w9WgXcQ");
    expect(extractYouTubeVideoId("https://www.youtube.com/shorts/dQw4w9WgXcQ")).toBe("dQw4w9WgXcQ");
    expect(extractYouTubeVideoId("https://m.youtube.com/watch?v=dQw4w9WgXcQ&feature=share")).toBe("dQw4w9WgXcQ");
    expect(extractYouTubeVideoId("https://www.youtube.com/embed/dQw4w9WgXcQ")).toBe("dQw4w9WgXcQ");
    expect(extractYouTubeVideoId("https://example.com/article")).toBeNull();
  });

  it("parses YouTube json3 and XML caption formats into segments", () => {
    const json3 = JSON.stringify({
      events: [
        { tStartMs: 1000, dDurationMs: 2500, segs: [{ utf8: "Hello " }, { utf8: "world" }] },
        { tStartMs: 4000, dDurationMs: 3000, segs: [{ utf8: "Testing RAG" }] },
      ],
    });
    const parsedJson = parseYouTubeCaptionBody(json3);
    expect(parsedJson.text).toBe("Hello world Testing RAG");
    expect(parsedJson.segments).toEqual([
      { startSec: 1, endSec: 3.5, text: "Hello world" },
      { startSec: 4, endSec: 7, text: "Testing RAG" },
    ]);

    const xml = '<transcript><text start="0.5" dur="2.0">First &amp; second</text><text start="3.0" dur="1.5">Line two</text></transcript>';
    const parsedXml = parseYouTubeCaptionBody(xml);
    expect(parsedXml.text).toBe("First & second Line two");
    expect(parsedXml.segments).toEqual([
      { startSec: 0.5, endSec: 2.5, text: "First & second" },
      { startSec: 3, endSec: 4.5, text: "Line two" },
    ]);
  });
});

describe("RAG chunking and similarity helpers", () => {
  it("chunks transcript segments with overlap and timestamps", () => {
    const chunks = chunkTranscriptSegments(
      [
        { startSec: 0, endSec: 5, speaker: "Alice", text: "one two three four five" },
        { startSec: 5, endSec: 12, speaker: "Bob", text: "six seven eight nine ten" },
        { startSec: 12, endSec: 20, speaker: "Alice", text: "eleven twelve thirteen fourteen fifteen" },
      ],
      "gemini-files-api",
      10,
      1
    );

    expect(chunks.length).toBeGreaterThanOrEqual(2);
    expect(chunks[0]?.metadata.startTimestamp).toBe("00:00");
    expect(chunks[0]?.metadata.speakers).toEqual(["Alice", "Bob"]);
    expect(chunks[chunks.length - 1]?.metadata.endTimestamp).toBe("00:20");
  });

  it("chunks plain text with overlap", () => {
    const words = Array.from({ length: 400 }, (_, i) => `word${i}`).join(" ");
    const chunks = chunkPlainText(words, "inline-text", 180, 30);
    expect(chunks.length).toBe(3);
    expect(chunks[0]?.content.endsWith("word179")).toBe(true);
    expect(chunks[1]?.content.startsWith("word150")).toBe(true);
  });

  it("computes cosine similarity and parses stored embeddings", () => {
    expect(cosineSimilarity([1, 0, 0], [1, 0, 0])).toBeCloseTo(1);
    expect(cosineSimilarity([1, 0, 0], [0, 1, 0])).toBeCloseTo(0);
    expect(cosineSimilarity([1, 2], [2, 4])).toBeCloseTo(1);
    expect(parseStoredEmbedding("[0.1, 0.2, 0.3]")).toEqual([0.1, 0.2, 0.3]);
    expect(parseStoredEmbedding([1, 2, 3])).toEqual([1, 2, 3]);
    expect(parseStoredEmbedding(null)).toBeNull();
  });

  it("classifies retryable Gemini errors and computes bounded backoff", () => {
    expect(isRetryableGeminiError(503)).toBe(true);
    expect(isRetryableGeminiError(429)).toBe(true);
    expect(isRetryableGeminiError(500, "UNAVAILABLE")).toBe(true);
    expect(isRetryableGeminiError(400, "INVALID_ARGUMENT")).toBe(false);
    expect(isGeminiUnavailable(503)).toBe(true);
    expect(isGeminiUnavailable(429, "RESOURCE_EXHAUSTED")).toBe(false);
    const delay0 = computeBackoffDelayMs(0, 100, 1000);
    expect(delay0).toBeGreaterThanOrEqual(100);
    expect(delay0).toBeLessThanOrEqual(1350);
  });

  it("throttles concurrency properly", async () => {
    let active = 0;
    let peak = 0;
    const output = await runWithConcurrency([1, 2, 3, 4], 2, async item => {
      active++;
      peak = Math.max(peak, active);
      await new Promise(resolve => setTimeout(resolve, 15));
      active--;
      return item * 2;
    });
    expect(output).toEqual([2, 4, 6, 8]);
    expect(peak).toBeLessThanOrEqual(2);
  });

  it("retries transient 503 responses and falls back only after primary exhaustion", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response("UNAVAILABLE", { status: 503 }))
      .mockResolvedValueOnce(new Response("UNAVAILABLE", { status: 503 }))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ candidates: [{ content: { parts: [{ text: "fallback ok" }] } }] }),
          { status: 200 }
        )
      );
    vi.stubGlobal("fetch", fetchMock);

    const result = await callGeminiGenerateContentWithRetry({
      apiKey: "test-key",
      model: "primary-model",
      fallbackModel: "backup-model",
      body: { contents: [] },
      operation: "Unit test generation",
      maxAttempts: 2,
      timeoutMs: 5000,
      totalBudgetMs: 15000,
    });

    expect(result.modelUsed).toBe("backup-model");
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(String(fetchMock.mock.calls[2][0])).toContain("backup-model");
  });
});
