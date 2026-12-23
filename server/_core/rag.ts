import { ENV } from "./env";
import { formatTimestamp, type TranscriptSegment } from "./media";

const GEMINI_API_BASE = "https://generativelanguage.googleapis.com";
const GEMINI_DEFAULT_MAX_ATTEMPTS = 4;
const GEMINI_BASE_DELAY_MS = 600;
const GEMINI_MAX_DELAY_MS = 6_000;
const GEMINI_REQUEST_TIMEOUT_MS = 20_000;
const GEMINI_TOTAL_BUDGET_MS = 55_000;

export function isRetryableGeminiError(status: number, body = ""): boolean {
  if (status === 503 || status === 429) return true;
  const upper = body.toUpperCase();
  return upper.includes("UNAVAILABLE") || upper.includes("RESOURCE_EXHAUSTED");
}

export function isGeminiUnavailable(status: number, body = ""): boolean {
  if (status === 503) return true;
  return body.toUpperCase().includes("UNAVAILABLE");
}

export function computeBackoffDelayMs(
  attemptIndex: number,
  baseDelayMs = GEMINI_BASE_DELAY_MS,
  maxDelayMs = GEMINI_MAX_DELAY_MS
): number {
  const exp = Math.min(maxDelayMs, baseDelayMs * 2 ** Math.max(0, attemptIndex));
  const jitter = Math.floor(Math.random() * 350);
  return Math.min(maxDelayMs + 350, exp + jitter);
}

function parseRetryAfterMs(headerValue: string | null): number | null {
  if (!headerValue) return null;
  const asSeconds = Number(headerValue.trim());
  if (Number.isFinite(asSeconds) && asSeconds >= 0) {
    return Math.min(GEMINI_MAX_DELAY_MS, Math.round(asSeconds * 1000));
  }
  const parsedDate = Date.parse(headerValue);
  if (!Number.isNaN(parsedDate)) {
    return Math.min(GEMINI_MAX_DELAY_MS, Math.max(0, parsedDate - Date.now()));
  }
  return null;
}

const sleepMs = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

export async function runWithConcurrency<T, R>(
  items: T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  const limit = Math.max(1, Math.floor(concurrency));
  const results = new Array<R>(items.length);
  let nextIndex = 0;

  const runner = async () => {
    while (true) {
      const current = nextIndex++;
      if (current >= items.length) return;
      results[current] = await worker(items[current], current);
    }
  };

  const workers = Array.from({ length: Math.min(limit, items.length) }, () => runner());
  await Promise.all(workers);
  return results;
}

interface GeminiGenerateResponse {
  candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
  usageMetadata?: {
    promptTokenCount?: number;
    candidatesTokenCount?: number;
    totalTokenCount?: number;
  };
}

export async function callGeminiGenerateContentWithRetry(params: {
  apiKey: string;
  model: string;
  fallbackModel?: string;
  body: Record<string, unknown>;
  operation: string;
  maxAttempts?: number;
  timeoutMs?: number;
  totalBudgetMs?: number;
}): Promise<{ data: GeminiGenerateResponse; modelUsed: string }> {
  const maxAttempts = params.maxAttempts ?? GEMINI_DEFAULT_MAX_ATTEMPTS;
  const timeoutMs = params.timeoutMs ?? GEMINI_REQUEST_TIMEOUT_MS;
  const totalBudgetMs = params.totalBudgetMs ?? GEMINI_TOTAL_BUDGET_MS;
  const deadline = Date.now() + totalBudgetMs;

  const tryModel = async (
    targetModel: string,
    attemptsForModel: number
  ): Promise<{ ok: true; data: GeminiGenerateResponse } | { ok: false; error: Error; sawUnavailable: boolean }> => {
    let lastError = new Error(`${params.operation} failed with model ${targetModel}.`);
    let sawUnavailable = false;

    for (let attempt = 0; attempt < attemptsForModel; attempt++) {
      const remainingBudget = deadline - Date.now();
      if (attempt > 0 && remainingBudget <= 1_000) {
        console.warn(
          `[RAG] ${params.operation} stopped retrying ${targetModel}: total timeout budget reached.`
        );
        break;
      }

      const perRequestTimeout = attempt === 0
        ? timeoutMs
        : Math.max(1_000, Math.min(timeoutMs, remainingBudget));

      try {
        const resp = await fetch(
          `${GEMINI_API_BASE}/v1beta/models/${encodeURIComponent(targetModel)}:generateContent?key=${encodeURIComponent(params.apiKey)}`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(params.body),
            signal: AbortSignal.timeout(perRequestTimeout),
          }
        );

        if (resp.ok) {
          const data = (await resp.json()) as GeminiGenerateResponse;
          return { ok: true, data };
        }

        const detail = await resp.text().catch(() => "");
        const status = resp.status;
        if (isGeminiUnavailable(status, detail)) {
          sawUnavailable = true;
        }
        lastError = new Error(
          `${params.operation} failed (${status}) on ${targetModel}: ${detail || resp.statusText}`
        );

        const retryable = isRetryableGeminiError(status, detail);
        if (!retryable || attempt >= attemptsForModel - 1) {
          return { ok: false, error: lastError, sawUnavailable };
        }

        const retryAfter = parseRetryAfterMs(resp.headers.get("retry-after"));
        const delayMs = Math.min(
          Math.max(computeBackoffDelayMs(attempt), retryAfter ?? 0),
          Math.max(0, deadline - Date.now() - 1_000)
        );
        console.warn(
          `[RAG] ${params.operation} got HTTP ${status} on ${targetModel} (attempt ${attempt + 1}/${attemptsForModel}); retrying in ${delayMs}ms.`
        );
        if (delayMs > 0) await sleepMs(delayMs);
      } catch (err) {
        const isTimeout =
          err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError");
        lastError = new Error(
          `${params.operation} ${isTimeout ? "timed out" : "network error"} on ${targetModel}: ${
            err instanceof Error ? err.message : String(err)
          }`
        );

        if (attempt >= attemptsForModel - 1) {
          return { ok: false, error: lastError, sawUnavailable };
        }

        const delayMs = Math.min(
          computeBackoffDelayMs(attempt),
          Math.max(0, deadline - Date.now() - 1_000)
        );
        console.warn(
          `[RAG] ${params.operation} ${isTimeout ? "timeout" : "network error"} on ${targetModel} (attempt ${attempt + 1}/${attemptsForModel}); retrying in ${delayMs}ms.`
        );
        if (delayMs > 0) await sleepMs(delayMs);
      }
    }

    return { ok: false, error: lastError, sawUnavailable };
  };

  const primaryResult = await tryModel(params.model, maxAttempts);
  if (primaryResult.ok) {
    return { data: primaryResult.data, modelUsed: params.model };
  }

  const fallbackModel = params.fallbackModel?.trim();
  if (primaryResult.sawUnavailable && fallbackModel && fallbackModel !== params.model) {
    const remainingBudget = deadline - Date.now();
    if (remainingBudget > 2_000) {
      console.warn(
        `[RAG] ${params.operation} exhausted primary model "${params.model}" with 503/UNAVAILABLE; falling back to "${fallbackModel}".`
      );
      const fallbackResult = await tryModel(fallbackModel, 2);
      if (fallbackResult.ok) {
        return { data: fallbackResult.data, modelUsed: fallbackModel };
      }
      throw fallbackResult.error;
    }
  }

  throw primaryResult.error;
}

export interface TextChunk {
  index: number;
  content: string;
  metadata: {
    source: string;
    wordCount: number;
    startSec?: number;
    endSec?: number;
    startTimestamp?: string;
    endTimestamp?: string;
    speakers?: string[];
    embedding?: number[];
    embeddingModel?: string;
    mediaKind?: string;
  };
}

export interface EmbeddedChunk {
  id: string;
  documentId: string;
  documentName: string;
  documentKind?: string;
  chunkIndex: number;
  content: string;
  score: number;
  startSec?: number;
  endSec?: number;
  startTimestamp?: string;
  endTimestamp?: string;
  speaker?: string;
}

export interface GeneratedAnswer {
  answer: string;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  model: string;
}

export interface EvaluationJudgement {
  contextPrecision: number;
  faithfulness: number;
  answerRelevancy: number;
}

function requireGeminiApiKey(): string {
  const key = ENV.geminiApiKey.trim();
  if (!key) {
    throw new Error("GEMINI_API_KEY is not configured. Add it to your root .env file to enable embeddings and grounded generation.");
  }
  return key;
}

export function chunkTranscriptSegments(
  segments: TranscriptSegment[],
  source: string,
  targetWords = 140,
  overlapSegments = 1
): TextChunk[] {
  const nonEmpty = segments.filter(seg => seg.text.trim().length > 0);
  if (nonEmpty.length === 0) return [];

  const chunks: TextChunk[] = [];
  let i = 0;

  while (i < nonEmpty.length) {
    const group: TranscriptSegment[] = [];
    let words = 0;
    let j = i;

    while (j < nonEmpty.length) {
      const segWords = nonEmpty[j].text.trim().split(/\s+/).length;
      if (group.length > 0 && words + segWords > targetWords) break;
      group.push(nonEmpty[j]);
      words += segWords;
      j++;
    }

    const speakers = Array.from(
      new Set(group.map(s => s.speaker).filter((s): s is string => Boolean(s)))
    );
    const startSec = group[0].startSec;
    const endSec = Math.max(startSec, group[group.length - 1].endSec);
    const content = group
      .map(s => (s.speaker ? `${s.speaker}: ${s.text}` : s.text))
      .join(" ")
      .replace(/\s+/g, " ")
      .trim();

    chunks.push({
      index: chunks.length,
      content,
      metadata: {
        source,
        wordCount: words,
        startSec,
        endSec,
        startTimestamp: formatTimestamp(startSec),
        endTimestamp: formatTimestamp(endSec),
        ...(speakers.length ? { speakers } : {}),
      },
    });

    if (j >= nonEmpty.length) break;
    i = Math.max(i + 1, j - overlapSegments);
  }

  return chunks;
}

export function chunkPlainText(
  text: string,
  source: string,
  chunkWords = 180,
  overlapWords = 30
): TextChunk[] {
  const normalized = text.replace(/\r\n/g, "\n").trim();
  if (!normalized) return [];

  const words = normalized.split(/\s+/).filter(Boolean);
  const step = Math.max(1, chunkWords - overlapWords);
  const chunks: TextChunk[] = [];

  for (let start = 0; start < words.length; start += step) {
    const slice = words.slice(start, start + chunkWords);
    const content = slice.join(" ").trim();
    if (!content) continue;
    chunks.push({
      index: chunks.length,
      content,
      metadata: {
        source,
        wordCount: slice.length,
      },
    });
    if (start + chunkWords >= words.length) break;
  }

  return chunks;
}

export function chunkContent(
  text: string,
  source: string,
  segments?: TranscriptSegment[]
): TextChunk[] {
  if (segments && segments.length > 0) {
    const segmentChunks = chunkTranscriptSegments(segments, source);
    if (segmentChunks.length > 0) return segmentChunks;
  }
  return chunkPlainText(text, source);
}

async function callBatchEmbed(
  model: string,
  texts: string[],
  taskType: "RETRIEVAL_DOCUMENT" | "RETRIEVAL_QUERY"
): Promise<number[][]> {
  const apiKey = requireGeminiApiKey();
  const dimensions = ENV.geminiEmbeddingDimensions;
  const url = `${GEMINI_API_BASE}/v1beta/models/${encodeURIComponent(model)}:batchEmbedContents?key=${encodeURIComponent(apiKey)}`;

  const requests = texts.map(text => ({
    model: `models/${model}`,
    content: { parts: [{ text }] },
    taskType,
    outputDimensionality: dimensions,
  }));

  const resp = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ requests }),
  });

  if (!resp.ok) {
    const detail = await resp.text().catch(() => "");
    const err = new Error(`Gemini embedding failed (${resp.status}) with model ${model}: ${detail || resp.statusText}`) as Error & { status?: number };
    err.status = resp.status;
    throw err;
  }

  const data = (await resp.json()) as {
    embeddings?: Array<{ values?: number[] }>;
  };
  if (!data.embeddings || data.embeddings.length !== texts.length) {
    throw new Error(`Gemini embedding returned unexpected count: expected ${texts.length}, got ${data.embeddings?.length ?? 0}`);
  }

  return data.embeddings.map((item, index) => {
    if (!Array.isArray(item.values) || item.values.length === 0) {
      throw new Error(`Gemini embedding returned empty vector for item ${index}`);
    }
    return item.values;
  });
}

export async function generateEmbeddings(
  texts: string[],
  taskType: "RETRIEVAL_DOCUMENT" | "RETRIEVAL_QUERY" = "RETRIEVAL_DOCUMENT"
): Promise<{ vectors: number[][]; model: string }> {
  if (texts.length === 0) return { vectors: [], model: ENV.geminiEmbeddingModel };
  requireGeminiApiKey();

  const primaryModel = ENV.geminiEmbeddingModel;
  const fallbackModel = primaryModel === "gemini-embedding-001" ? "gemini-embedding-2" : "gemini-embedding-001";
  const BATCH_SIZE = 50;

  let activeModel = primaryModel;
  const allVectors: number[][] = [];

  for (let start = 0; start < texts.length; start += BATCH_SIZE) {
    const batch = texts.slice(start, start + BATCH_SIZE);
    try {
      const vectors = await callBatchEmbed(activeModel, batch, taskType);
      allVectors.push(...vectors);
    } catch (error) {
      const status = (error as { status?: number }).status;
      if (status === 404 && activeModel === primaryModel) {
        console.warn(`[RAG] Embedding model "${primaryModel}" returned 404; retrying with "${fallbackModel}".`);
        activeModel = fallbackModel;
        const vectors = await callBatchEmbed(activeModel, batch, taskType);
        allVectors.push(...vectors);
      } else {
        throw error;
      }
    }
  }

  return { vectors: allVectors, model: activeModel };
}

export function cosineSimilarity(a: number[], b: number[]): number {
  if (!a.length || !b.length || a.length !== b.length) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  return denom === 0 ? 0 : dot / denom;
}

export function parseStoredEmbedding(value: unknown): number[] | null {
  if (Array.isArray(value) && value.length > 0 && typeof value[0] === "number") {
    return value as number[];
  }
  if (typeof value === "string" && value.startsWith("[")) {
    try {
      const parsed = JSON.parse(value);
      if (Array.isArray(parsed) && parsed.length > 0 && typeof parsed[0] === "number") {
        return parsed as number[];
      }
    } catch {
      return null;
    }
  }
  return null;
}

export async function generateGroundedAnswer(
  question: string,
  chunks: EmbeddedChunk[]
): Promise<GeneratedAnswer> {
  const apiKey = requireGeminiApiKey();
  const model = ENV.geminiModel;

  const contextBlocks = chunks.map((chunk, index) => {
    const timeLabel =
      chunk.startTimestamp && chunk.endTimestamp
        ? ` [${chunk.startTimestamp}–${chunk.endTimestamp}]`
        : "";
    return `[${index + 1}] ${chunk.documentName} (Chunk ${chunk.chunkIndex + 1})${timeLabel}\n${chunk.content}`;
  });

  const systemInstruction = [
    "You are ContextCore, a strictly grounded RAG assistant.",
    "Answer the user's question using ONLY the supplied context excerpts.",
    "Cite sources inline using bracketed numbers like [1] or [2] (and timestamps when present).",
    "If the context does not contain enough information to answer the question, respond clearly: I could not find this information in the indexed material.",
    "Keep your answer concise, accurate, and directly tied to the evidence.",
  ].join(" ");

  const { data, modelUsed } = await callGeminiGenerateContentWithRetry({
    apiKey,
    model,
    fallbackModel: ENV.geminiFallbackModel,
    operation: "Gemini answer generation",
    body: {
      system_instruction: { parts: [{ text: systemInstruction }] },
      contents: [
        {
          role: "user",
          parts: [
            {
              text: `Question: ${question}\n\nContext:\n${contextBlocks.join("\n\n") || "(no matching chunks found)"}`,
            },
          ],
        },
      ],
      generationConfig: {
        temperature: 0.1,
      },
    },
  });

  const answer =
    data.candidates?.[0]?.content?.parts?.map(part => part.text ?? "").join("").trim() ?? "";
  if (!answer) {
    throw new Error("Gemini returned an empty answer.");
  }

  const inputTokens = data.usageMetadata?.promptTokenCount ?? 0;
  const outputTokens = data.usageMetadata?.candidatesTokenCount ?? 0;
  const totalTokens = data.usageMetadata?.totalTokenCount ?? inputTokens + outputTokens;

  return { answer, inputTokens, outputTokens, totalTokens, model: modelUsed };
}

export async function judgeRagAnswer(
  question: string,
  answer: string,
  chunks: EmbeddedChunk[]
): Promise<EvaluationJudgement> {
  const apiKey = requireGeminiApiKey();
  const model = ENV.geminiModel;

  const contextText = chunks
    .map((c, idx) => `[${idx + 1}] ${c.documentName}: ${c.content}`)
    .join("\n\n");

  const prompt = [
    "Evaluate this RAG response objectively using decimal scores between 0.0 and 1.0.",
    `Question: ${question}`,
    `Context:\n${contextText || "(empty)"}`,
    `Answer: ${answer}`,
    'Return ONLY JSON: {"contextPrecision": number, "faithfulness": number, "answerRelevancy": number}',
    "- contextPrecision: fraction of retrieved context relevant to the question.",
    "- faithfulness: fraction of claims in the answer directly supported by the context.",
    "- answerRelevancy: how directly and completely the answer addresses the question.",
  ].join("\n\n");

  const { data } = await callGeminiGenerateContentWithRetry({
    apiKey,
    model,
    fallbackModel: ENV.geminiFallbackModel,
    operation: "Gemini evaluation",
    body: {
      contents: [{ role: "user", parts: [{ text: prompt }] }],
      generationConfig: {
        temperature: 0,
        responseMimeType: "application/json",
      },
    },
  });

  const raw = data.candidates?.[0]?.content?.parts?.map(part => part.text ?? "").join("").trim() ?? "";
  const parsed = parseJsonObjectFromText<{
    contextPrecision?: number;
    faithfulness?: number;
    answerRelevancy?: number;
  }>(raw);

  const clamp = (val: unknown) => {
    const n = Number(val);
    if (!Number.isFinite(n)) return 0;
    return Math.max(0, Math.min(1, Number(n.toFixed(4))));
  };

  return {
    contextPrecision: clamp(parsed.contextPrecision),
    faithfulness: clamp(parsed.faithfulness),
    answerRelevancy: clamp(parsed.answerRelevancy),
  };
}

function parseJsonObjectFromText<T>(raw: string): T {
  const trimmed = raw.trim();
  try {
    return JSON.parse(trimmed) as T;
  } catch {
    const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (fenced) return JSON.parse(fenced[1].trim()) as T;
    const first = trimmed.indexOf("{");
    const last = trimmed.lastIndexOf("}");
    if (first !== -1 && last > first) return JSON.parse(trimmed.slice(first, last + 1)) as T;
    throw new Error("Evaluation model did not return valid JSON.");
  }
}
