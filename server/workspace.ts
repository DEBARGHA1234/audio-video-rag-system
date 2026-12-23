import { createHash } from "node:crypto";
import fsp from "node:fs/promises";
import type { Citation, SourceKind } from "@shared/types";
import { checkDbHealth } from "./db";
import { storagePut } from "./storage";
import { CONTEXTCORE_WORKSPACE_ID, formatSupabaseError, getSupabase, requireData, requireMutation } from "./supabase";
import { ENV } from "./_core/env";
import {
  extractTextFromFile,
  extractYouTubeVideoId,
  fetchUrlText,
  fetchYouTubeTranscript,
  isFfmpegAvailable,
  resolveMimeType,
  type TranscriptSegment,
} from "./_core/media";
import {
  chunkContent,
  cosineSimilarity,
  generateEmbeddings,
  generateGroundedAnswer,
  judgeRagAnswer,
  parseStoredEmbedding,
  runWithConcurrency,
  type EmbeddedChunk,
} from "./_core/rag";

export type DocumentStatus = "indexed" | "processing" | "failed";
export type { SourceKind };

export interface IndexedDocument {
  id: string;
  name: string;
  kind: SourceKind;
  size: string;
  chunks: number;
  status: DocumentStatus;
  uploadedAt: string;
  uploadedAtIso: string;
  summary: string;
  source: string;
  tags: string[];
  content: string;
}

export interface QueryLog {
  id: string;
  question: string;
  answer: string;
  citations: Citation[];
  latency: number;
  tokens: number;
  cacheHit: boolean;
  createdAt: string;
  model?: string | null;
}

export interface IngestInput {
  name?: string;
  source: string;
  kind?: string;
  content?: string;
  size?: number;
  sessionId?: string;
}

export interface UploadedFileIngestResult {
  document: Omit<IndexedDocument, "content">;
  chunkCount: number;
  segmentCount: number;
  language?: string;
  durationSec?: number;
  transcriptionMethod?: string;
  ffmpegUsed: boolean;
  storageWarning?: string;
}

type DocumentRow = {
  id: string;
  name: string;
  kind: SourceKind;
  display_size: string;
  chunk_count: number;
  status: DocumentStatus;
  uploaded_at: string;
  summary: string;
  source_uri: string;
  tags: string[];
  cleaned_content: string;
};

type QueryRow = {
  id: string;
  question: string;
  answer: string;
  latency_ms: number | null;
  total_tokens: number | null;
  cache_hit: boolean;
  created_at: string;
  status: string;
  model?: string | null;
};

type CitationRow = {
  query_id: string;
  document_id: string;
  rank: number;
  score: number;
  excerpt: string;
  documents?: { name: string } | Array<{ name: string }> | null;
};

type ChunkWithDocumentRow = {
  id: string;
  document_id: string;
  chunk_index: number;
  content: string;
  metadata: Record<string, unknown> | null;
  embedding?: unknown;
  documents?: { id: string; name: string; kind: string; status: string } | Array<{ id: string; name: string; kind: string; status: string }> | null;
};

function normalize(value: string) {
  return value.toLowerCase().replace(/\s+/g, " ").trim();
}

function hash(value: string) {
  return createHash("sha256").update(value).digest("hex");
}

function kindFromInput(input: IngestInput): SourceKind {
  const validKinds: SourceKind[] = ["PDF", "DOCX", "MD", "CSV", "JSON", "URL", "TXT", "AUDIO", "VIDEO"];
  if (input.kind && validKinds.includes(input.kind.toUpperCase() as SourceKind)) {
    return input.kind.toUpperCase() as SourceKind;
  }
  if (/^https?:\/\//i.test(input.source.trim())) return "URL";
  const extension = input.name?.split(".").pop()?.toLowerCase();
  if (extension === "pdf") return "PDF";
  if (extension === "docx") return "DOCX";
  if (extension === "md" || extension === "markdown") return "MD";
  if (extension === "csv") return "CSV";
  if (extension === "json") return "JSON";
  if (["mp4", "mov", "mkv", "avi", "mpeg", "mpg", "3gp", "webm", "m4v"].includes(extension ?? "")) return "VIDEO";
  if (["mp3", "wav", "m4a", "aac", "ogg", "flac", "opus"].includes(extension ?? "")) return "AUDIO";
  return "TXT";
}

function formatBytes(bytes?: number) {
  if (!bytes) return "Text source";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function relativeTime(value: string | null | undefined) {
  if (!value) return "Never";
  const ts = new Date(value).getTime();
  if (Number.isNaN(ts)) return "Unknown";
  const elapsed = Math.max(0, Date.now() - ts);
  const minutes = Math.floor(elapsed / 60000);
  if (minutes < 1) return "Just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} hr ago`;
  return new Date(value).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

function mapDocument(row: DocumentRow): IndexedDocument {
  return {
    id: row.id,
    name: row.name,
    kind: row.kind,
    size: row.display_size,
    chunks: row.chunk_count,
    status: row.status,
    uploadedAt: relativeTime(row.uploaded_at),
    uploadedAtIso: row.uploaded_at,
    summary: row.summary,
    source: row.source_uri,
    tags: row.tags ?? [],
    content: row.cleaned_content,
  };
}

function mapQuery(row: QueryRow, citations: Citation[] = []): QueryLog {
  return {
    id: row.id,
    question: row.question,
    answer: row.answer,
    citations,
    latency: (row.latency_ms ?? 0) / 1000,
    tokens: row.total_tokens ?? 0,
    cacheHit: row.cache_hit,
    createdAt: relativeTime(row.created_at),
    model: row.model ?? null,
  };
}

async function getCitations(queryIds: string[]) {
  if (!queryIds.length) return new Map<string, Citation[]>();
  const supabase = getSupabase();
  const result = await supabase
    .from("query_citations")
    .select("query_id, document_id, rank, score, excerpt, documents(name)")
    .in("query_id", queryIds)
    .order("rank", { ascending: true });
  const rows = requireData(result, "Loading citations") as CitationRow[];
  const grouped = new Map<string, Citation[]>();
  for (const row of rows) {
    const list = grouped.get(row.query_id) ?? [];
    const relatedDocument = Array.isArray(row.documents) ? row.documents[0] : row.documents;
    list.push({
      documentId: row.document_id,
      document: relatedDocument?.name ?? "Source",
      chunk: `Chunk ${row.rank}`,
      score: Number(row.score),
      excerpt: row.excerpt,
    });
    grouped.set(row.query_id, list);
  }
  return grouped;
}

async function getRecentQueries(limit: number) {
  const supabase = getSupabase();
  const result = await supabase
    .from("queries")
    .select("id, question, answer, latency_ms, total_tokens, cache_hit, created_at, status, model")
    .eq("workspace_id", CONTEXTCORE_WORKSPACE_ID)
    .order("created_at", { ascending: false })
    .limit(limit);
  const rows = requireData(result, "Loading queries") as QueryRow[];
  const grouped = await getCitations(rows.map(row => row.id));
  return rows.map(row => mapQuery(row, grouped.get(row.id) ?? []));
}

async function getDocuments(limit = 100) {
  const supabase = getSupabase();
  const result = await supabase
    .from("documents")
    .select("id, name, kind, display_size, chunk_count, status, uploaded_at, summary, source_uri, tags, cleaned_content")
    .eq("workspace_id", CONTEXTCORE_WORKSPACE_ID)
    .order("uploaded_at", { ascending: false })
    .limit(limit);
  return (requireData(result, "Loading documents") as DocumentRow[]).map(mapDocument);
}

async function countRows(table: string, filter?: { column: string; value: string | boolean }) {
  const supabase = getSupabase();
  // Use GET with limit(0) instead of head: true so PostgREST returns full JSON error details on failure.
  let query = supabase
    .from(table)
    .select("id", { count: "exact" })
    .eq("workspace_id", CONTEXTCORE_WORKSPACE_ID)
    .limit(0);
  if (filter) {
    query = query.eq(filter.column, filter.value);
  }
  const result = await query;
  if (result.error) {
    console.error(`[Supabase] Counting ${table} failed:`, {
      table,
      filter,
      status: result.status,
      statusText: result.statusText,
      code: result.error.code,
      message: result.error.message,
      details: result.error.details,
      hint: result.error.hint,
    });
    throw new Error(
      `Counting ${table} failed: ${formatSupabaseError(result.error, result.status, result.statusText)}`
    );
  }
  return result.count ?? 0;
}

function isMissingColumnError(message: string | undefined, columnName: string): boolean {
  if (!message) return false;
  const lower = message.toLowerCase();
  return (
    (lower.includes("column") && lower.includes(columnName.toLowerCase()) && lower.includes("does not exist")) ||
    (lower.includes("could not find") && lower.includes(columnName.toLowerCase()))
  );
}

export async function getSystemStatus() {
  const [ffmpeg, dbHealth] = await Promise.all([isFfmpegAvailable(), checkDbHealth()]);
  return {
    geminiConfigured: Boolean(ENV.geminiApiKey.trim()),
    geminiModel: ENV.geminiModel,
    geminiEmbeddingModel: ENV.geminiEmbeddingModel,
    supabaseConfigured: Boolean(ENV.supabaseUrl.trim() && ENV.supabaseServiceRoleKey.trim()),
    database: dbHealth,
    ffmpegAvailable: ffmpeg,
    authDisabled: ENV.disableAuth,
  };
}

export async function getOverview() {
  const supabase = getSupabase();
  const [
    documents,
    queries,
    activityResult,
    usageResult,
    evaluationTrendResult,
    documentCount,
    queryCount,
    chunkCount,
    processingCount,
    cachedQueryCount,
    failedQueryCount,
    dbHealth,
    ffmpeg,
  ] = await Promise.all([
    getDocuments(5),
    getRecentQueries(5),
    supabase
      .from("activity_events")
      .select("id, label, detail, tone, created_at")
      .eq("workspace_id", CONTEXTCORE_WORKSPACE_ID)
      .order("created_at", { ascending: false })
      .limit(6),
    supabase
      .from("usage_daily")
      .select("day, users_count, documents_count, queries_count, daily_active_users, indexed_chunks, request_count, cached_request_count, failed_request_count, input_tokens, output_tokens, estimated_cost_usd, avg_latency_ms, p95_latency_ms")
      .eq("workspace_id", CONTEXTCORE_WORKSPACE_ID)
      .order("day", { ascending: false })
      .limit(7),
    supabase
      .from("evaluation_daily")
      .select("day, context_precision, faithfulness, answer_relevancy")
      .eq("workspace_id", CONTEXTCORE_WORKSPACE_ID)
      .order("day", { ascending: true })
      .limit(7),
    countRows("documents"),
    countRows("queries"),
    countRows("document_chunks"),
    countRows("documents", { column: "status", value: "processing" }),
    countRows("queries", { column: "cache_hit", value: true }),
    countRows("queries", { column: "status", value: "failed" }),
    checkDbHealth(),
    isFfmpegAvailable(),
  ]);

  const activityRows = requireData(activityResult, "Loading activity") as Array<{
    id: string;
    label: string;
    detail: string;
    tone: "good" | "info" | "warn";
    created_at: string;
  }>;
  const usage = (
    requireData(usageResult, "Loading usage") as Array<{
      day: string;
      users_count: number;
      documents_count: number;
      queries_count: number;
      daily_active_users: number;
      indexed_chunks: number;
      request_count: number;
      cached_request_count: number;
      failed_request_count: number;
      input_tokens: number;
      output_tokens: number;
      estimated_cost_usd: number;
      avg_latency_ms: number | null;
      p95_latency_ms: number | null;
    }>
  ).reverse();
  const trend = requireData(evaluationTrendResult, "Loading evaluation trend") as Array<{
    day: string;
    context_precision: number;
    faithfulness: number;
    answer_relevancy: number;
  }>;

  const latestUsage = usage[usage.length - 1];
  const latestEvaluation = trend.length ? trend[trend.length - 1] : null;
  const newestDoc = documents[0];

  const recentAvgLatency = queries.length
    ? queries.reduce((sum, q) => sum + q.latency, 0) / queries.length
    : 0;
  const errorRate = queryCount > 0 ? Number(((failedQueryCount / queryCount) * 100).toFixed(1)) : 0;
  const cacheHitRate = queryCount > 0 ? Math.round((cachedQueryCount / queryCount) * 100) : 0;

  return {
    metrics: {
      users: latestUsage?.users_count ?? 0,
      documents: documentCount,
      queries: queryCount,
      avgLatency: Number(
        (latestUsage?.avg_latency_ms ? latestUsage.avg_latency_ms / 1000 : recentAvgLatency).toFixed(2)
      ),
      errorRate,
      dailyActiveUsers: latestUsage?.daily_active_users ?? 0,
      cacheHitRate,
    },
    documents: documents.map(({ content: _content, ...document }) => document),
    queries,
    activity: activityRows.map(row => ({
      id: row.id,
      label: row.label,
      detail: row.detail,
      tone: row.tone,
      at: relativeTime(row.created_at),
    })),
    health: {
      api: ENV.geminiApiKey.trim() ? "operational" : "unconfigured",
      database: dbHealth.status,
      databaseDetail: dbHealth.detail,
      index: "operational",
      queue: processingCount,
      lastIndexed: relativeTime(newestDoc?.uploadedAtIso),
      geminiConfigured: Boolean(ENV.geminiApiKey.trim()),
      ffmpegAvailable: ffmpeg,
    },
    corpus: {
      indexed: documentCount,
      chunks: chunkCount,
      sources: documentCount,
      lastUpdated: relativeTime(newestDoc?.uploadedAtIso),
    },
    apiUsage: usage.map(row => ({
      day: new Date(`${row.day}T00:00:00Z`).toLocaleDateString("en-US", { weekday: "short", timeZone: "UTC" }),
      requests: row.request_count,
      cached: row.request_count ? Math.round((row.cached_request_count / row.request_count) * 100) : 0,
      errors: row.request_count ? Number(((row.failed_request_count / row.request_count) * 100).toFixed(1)) : 0,
    })),
    tokenUsage: usage.map(row => ({
      day: new Date(`${row.day}T00:00:00Z`).toLocaleDateString("en-US", { weekday: "short", timeZone: "UTC" }),
      input: Math.round(row.input_tokens / 1000),
      output: Math.round(row.output_tokens / 1000),
      cost: Number(row.estimated_cost_usd),
    })),
    evaluationTrend: trend.map(row => ({
      day: new Date(`${row.day}T00:00:00Z`).toLocaleDateString("en-US", { weekday: "short", timeZone: "UTC" }),
      precision: Number(row.context_precision) * 100,
      faithfulness: Number(row.faithfulness) * 100,
      relevancy: Number(row.answer_relevancy) * 100,
    })),
    evaluationSummary: latestEvaluation
      ? {
          contextPrecision: Number(latestEvaluation.context_precision),
          faithfulness: Number(latestEvaluation.faithfulness),
          answerRelevancy: Number(latestEvaluation.answer_relevancy),
        }
      : null,
  };
}

export async function listDocuments(page = 1, pageSize = 6, search = "") {
  const supabase = getSupabase();
  let query = supabase
    .from("documents")
    .select(
      "id, name, kind, display_size, chunk_count, status, uploaded_at, summary, source_uri, tags, cleaned_content",
      { count: "exact" }
    )
    .eq("workspace_id", CONTEXTCORE_WORKSPACE_ID)
    .order("uploaded_at", { ascending: false });

  if (search.trim()) {
    const escaped = search.trim().replaceAll(",", " ");
    query = query.or(`name.ilike.%${escaped}%,summary.ilike.%${escaped}%`);
  }

  const start = (page - 1) * pageSize;
  const [result, totalChunks, latestDocResult] = await Promise.all([
    query.range(start, start + pageSize - 1),
    countRows("document_chunks"),
    supabase
      .from("documents")
      .select("uploaded_at")
      .eq("workspace_id", CONTEXTCORE_WORKSPACE_ID)
      .order("uploaded_at", { ascending: false })
      .limit(1)
      .maybeSingle(),
  ]);

  const rows = requireData(result, "Loading document library") as DocumentRow[];
  const total = result.count ?? 0;

  return {
    items: rows.map(mapDocument).map(({ content: _content, ...document }) => document),
    page,
    pageSize,
    total,
    totalChunks,
    lastUpdated: relativeTime(latestDocResult.data?.uploaded_at),
    hasMore: start + pageSize < total,
  };
}

async function indexDocumentContent(params: {
  name: string;
  kind: SourceKind;
  sourceUri: string;
  content: string;
  sizeBytes?: number;
  tags?: string[];
  segments?: TranscriptSegment[];
  sourceLabel?: string;
  sessionId?: string;
}): Promise<{ document: Omit<IndexedDocument, "content">; chunkCount: number }> {
  const supabase = getSupabase();
  const cleanContent = params.content.replace(/\r\n/g, "\n").trim();
  if (!cleanContent) {
    throw new Error(`Cannot index "${params.name}": extracted content is empty.`);
  }

  const chunks = chunkContent(cleanContent, params.sourceLabel || "ingest", params.segments);
  if (chunks.length === 0) {
    throw new Error(`Chunking produced zero chunks for "${params.name}".`);
  }

  // Generate real vector embeddings using GEMINI_API_KEY
  const { vectors, model: embeddingModel } = await generateEmbeddings(
    chunks.map(chunk => chunk.content),
    "RETRIEVAL_DOCUMENT"
  );

  const id = crypto.randomUUID();
  const summary =
    cleanContent.replace(/\s+/g, " ").slice(0, 180) + (cleanContent.length > 180 ? "…" : "");

  const documentRow = {
    id,
    workspace_id: CONTEXTCORE_WORKSPACE_ID,
    name: params.name,
    kind: params.kind,
    source_uri: params.sourceUri,
    content_hash: hash(cleanContent),
    raw_size_bytes: params.sizeBytes ?? null,
    display_size: formatBytes(params.sizeBytes),
    status: "indexed" as const,
    summary,
    cleaned_content: cleanContent,
    tags: params.tags ?? [params.kind],
    chunk_count: chunks.length,
    uploaded_by_manus_user_id: null,
    is_demo: false,
  };

  const insertResult = await supabase
    .from("documents")
    .insert(documentRow)
    .select(
      "id, name, kind, display_size, chunk_count, status, uploaded_at, summary, source_uri, tags, cleaned_content"
    )
    .single();

  if (insertResult.error) {
    if (params.kind === "VIDEO" && insertResult.error.message.toLowerCase().includes("kind")) {
      throw new Error(
        `Supabase documents table rejected kind "VIDEO" (${insertResult.error.message}). Run the documents_kind_check update from supabase-rag-migration.sql in your Supabase SQL Editor.`
      );
    }
    throw new Error(`Saving document failed: ${insertResult.error.message}`);
  }
  const inserted = insertResult.data as DocumentRow;

  const cleanSessionId = params.sessionId?.trim() || undefined;
  const baseChunkRows = chunks.map((chunk, index) => ({
    id: crypto.randomUUID(),
    document_id: id,
    workspace_id: CONTEXTCORE_WORKSPACE_ID,
    chunk_index: chunk.index,
    content: chunk.content,
    content_hash: hash(`${id}:${chunk.index}:${chunk.content}`),
    metadata: {
      ...chunk.metadata,
      mediaKind: params.kind,
      embeddingModel,
      embedding: vectors[index],
      ...(cleanSessionId ? { sessionId: cleanSessionId } : {}),
    },
    is_demo: false,
  }));

  // Write native pgvector `embedding` column when available; otherwise fall back cleanly to metadata.embedding
  const chunkWithVectorRows = baseChunkRows.map((row, index) => ({
    ...row,
    embedding: vectors[index],
  }));

  let chunkInsert = await supabase.from("document_chunks").insert(chunkWithVectorRows);
  if (chunkInsert.error && isMissingColumnError(chunkInsert.error.message, "embedding")) {
    chunkInsert = await supabase.from("document_chunks").insert(baseChunkRows);
  }
  if (chunkInsert.error) {
    // Avoid leaving an orphaned document without chunks
    await supabase.from("documents").delete().eq("id", id);
    throw new Error(`Saving document chunks failed: ${chunkInsert.error.message}`);
  }

  requireMutation(
    await supabase.from("activity_events").insert({
      workspace_id: CONTEXTCORE_WORKSPACE_ID,
      event_type: "index_refreshed",
      label: `${params.kind} indexed`,
      detail: `${params.name} · ${chunks.length} embedded chunks (${embeddingModel})`,
      tone: "good",
      is_demo: false,
    }),
    "Saving activity"
  );

  const { content: _content, ...docWithoutContent } = mapDocument(inserted);
  return { document: docWithoutContent, chunkCount: chunks.length };
}

export async function ingestSource(input: IngestInput) {
  const source = input.source.trim();
  if (!source) {
    throw new Error("Source text or URL is required.");
  }

  const isUrl = /^https?:\/\//i.test(source);
  let name = input.name?.trim();
  let kind = kindFromInput(input);
  let content = input.content?.trim() ?? "";
  let segments: TranscriptSegment[] | undefined;
  let tags: string[] = [kind, "Embedded"];
  let sourceLabel = isUrl ? "url-fetch" : "inline-text";

  if (isUrl && (!content || content === source)) {
    const youtubeId = extractYouTubeVideoId(source);
    if (youtubeId) {
      const yt = await fetchYouTubeTranscript(source);
      content = yt.text;
      name = name || yt.title;
      kind = "VIDEO";
      segments = yt.segments;
      sourceLabel = yt.transcriptionMethod || "youtube-captions";
      tags = [
        "VIDEO",
        "YouTube",
        ...(yt.language ? [yt.language] : []),
        yt.transcriptionMethod === "youtube-ytdlp-gemini" ? "Gemini" : "Captions",
      ];
    } else {
      const fetched = await fetchUrlText(source);
      content = fetched.text;
      name = name || fetched.title;
      kind = "URL";
      tags = ["URL", "Embedded"];
    }
  } else {
    if (!content) content = source;
    if (!name) {
      name = isUrl ? new URL(source).hostname : "Pasted note.txt";
    }
  }

  const { document } = await indexDocumentContent({
    name,
    kind,
    sourceUri: isUrl ? source : `inline://${encodeURIComponent(name)}`,
    content,
    sizeBytes: input.size ?? Buffer.byteLength(content, "utf8"),
    tags,
    segments,
    sourceLabel,
    sessionId: input.sessionId,
  });

  return document;
}

export async function ingestUploadedFile(params: {
  filePath: string;
  fileName: string;
  mimeType?: string;
  size: number;
  sessionId?: string;
}): Promise<UploadedFileIngestResult> {
  const resolvedMime = resolveMimeType(params.fileName, params.mimeType);
  console.info(
    `[Upload] Processing "${params.fileName}" (${resolvedMime}, ${formatBytes(params.size)})`
  );

  const extraction = await extractTextFromFile(params.filePath, params.fileName, resolvedMime);

  let sourceUri = `upload://${encodeURIComponent(params.fileName)}`;
  let storageWarning: string | undefined;
  try {
    const fileBytes = await fsp.readFile(params.filePath);
    const stored = await storagePut(
      `uploads/${Date.now()}_${params.fileName.replace(/[^a-zA-Z0-9._-]/g, "_")}`,
      fileBytes,
      resolvedMime
    );
    sourceUri = stored.url;
  } catch (error) {
    storageWarning = `Source file was processed and indexed, but archiving the raw file to Supabase Storage failed: ${
      error instanceof Error ? error.message : String(error)
    }`;
    console.warn(`[Upload] ${storageWarning}`);
  }

  const tags: string[] = [extraction.kind];
  if (extraction.language) tags.push(extraction.language);
  if (extraction.ffmpegUsed) tags.push("ffmpeg");

  const { document, chunkCount } = await indexDocumentContent({
    name: params.fileName,
    kind: extraction.kind,
    sourceUri,
    content: extraction.text,
    sizeBytes: params.size,
    tags,
    segments: extraction.segments,
    sourceLabel: extraction.transcriptionMethod || "upload",
    sessionId: params.sessionId,
  });

  return {
    document,
    chunkCount,
    segmentCount: extraction.segments?.length ?? 0,
    language: extraction.language,
    durationSec: extraction.durationSec,
    transcriptionMethod: extraction.transcriptionMethod,
    ffmpegUsed: extraction.ffmpegUsed,
    ...(storageWarning ? { storageWarning } : {}),
  };
}

async function retrieveRelevantChunks(
  question: string,
  topK: number,
  sessionId?: string
): Promise<EmbeddedChunk[]> {
  const supabase = getSupabase();
  const activeSessionId = sessionId?.trim() || undefined;

  // Attempt selecting top-level `embedding` column as well as metadata
  const withEmbedding = await supabase
    .from("document_chunks")
    .select("id, document_id, chunk_index, content, metadata, embedding, documents(id, name, kind, status)")
    .eq("workspace_id", CONTEXTCORE_WORKSPACE_ID)
    .limit(2000);

  let rows: ChunkWithDocumentRow[];
  if (withEmbedding.error && isMissingColumnError(withEmbedding.error.message, "embedding")) {
    const withoutEmbedding = await supabase
      .from("document_chunks")
      .select("id, document_id, chunk_index, content, metadata, documents(id, name, kind, status)")
      .eq("workspace_id", CONTEXTCORE_WORKSPACE_ID)
      .limit(2000);
    rows = requireData(withoutEmbedding, "Loading indexed chunks") as ChunkWithDocumentRow[];
  } else {
    rows = requireData(withEmbedding, "Loading indexed chunks") as ChunkWithDocumentRow[];
  }

  // Soft-reset session scoping: only retrieve chunks uploaded in this active chat session
  if (activeSessionId) {
    rows = rows.filter(row => row.metadata?.sessionId === activeSessionId);
  }

  if (rows.length === 0) {
    return [];
  }

  // Backfill embeddings for any legacy chunks missing vectors so similarity search is always real
  const missingVectorRows = rows.filter(row => {
    const vector =
      parseStoredEmbedding(row.embedding) ??
      parseStoredEmbedding(row.metadata?.embedding);
    return !vector;
  });

  if (missingVectorRows.length > 0) {
    console.info(`[RAG] Generating missing embeddings for ${missingVectorRows.length} existing chunks...`);
    const { vectors, model } = await generateEmbeddings(
      missingVectorRows.map(r => r.content),
      "RETRIEVAL_DOCUMENT"
    );
    await Promise.all(
      missingVectorRows.map(async (row, idx) => {
        const nextMeta = {
          ...(row.metadata ?? {}),
          embedding: vectors[idx],
          embeddingModel: model,
        };
        row.metadata = nextMeta;
        row.embedding = vectors[idx];
        await supabase
          .from("document_chunks")
          .update({ metadata: nextMeta })
          .eq("id", row.id);
      })
    );
  }

  const { vectors: queryVectors } = await generateEmbeddings([question], "RETRIEVAL_QUERY");
  const queryVector = queryVectors[0];

  const scored: EmbeddedChunk[] = [];
  for (const row of rows) {
    const vector =
      parseStoredEmbedding(row.embedding) ??
      parseStoredEmbedding(row.metadata?.embedding);
    if (!vector) continue;

    const doc = Array.isArray(row.documents) ? row.documents[0] : row.documents;
    if (!doc) continue;

    const score = cosineSimilarity(queryVector, vector);
    const meta = row.metadata ?? {};
    const speakers = Array.isArray(meta.speakers) ? (meta.speakers as string[]) : undefined;

    scored.push({
      id: row.id,
      documentId: row.document_id,
      documentName: doc.name,
      documentKind: doc.kind,
      chunkIndex: row.chunk_index,
      content: row.content,
      score,
      startSec: typeof meta.startSec === "number" ? meta.startSec : undefined,
      endSec: typeof meta.endSec === "number" ? meta.endSec : undefined,
      startTimestamp: typeof meta.startTimestamp === "string" ? meta.startTimestamp : undefined,
      endTimestamp: typeof meta.endTimestamp === "string" ? meta.endTimestamp : undefined,
      speaker: speakers?.length ? speakers.join(", ") : undefined,
    });
  }

  return scored
    .sort((a, b) => b.score - a.score)
    .slice(0, Math.max(1, topK));
}

function toCitation(chunk: EmbeddedChunk): Citation {
  const timePrefix =
    chunk.startTimestamp && chunk.endTimestamp
      ? `[${chunk.startTimestamp}–${chunk.endTimestamp}] `
      : "";
  const excerptBody = chunk.content.length > 220 ? `${chunk.content.slice(0, 220)}…` : chunk.content;
  return {
    documentId: chunk.documentId,
    document: chunk.documentName,
    chunk: `Chunk ${chunk.chunkIndex + 1}`,
    chunkIndex: chunk.chunkIndex,
    score: Number(chunk.score.toFixed(4)),
    excerpt: `${timePrefix}${excerptBody}`,
    startTimestamp: chunk.startTimestamp,
    endTimestamp: chunk.endTimestamp,
    startSec: chunk.startSec,
    endSec: chunk.endSec,
    speaker: chunk.speaker,
  };
}

export async function askQuestion(question: string, sessionId?: string) {
  const supabase = getSupabase();
  const trimmedQuestion = question.trim();
  const activeSessionId = sessionId?.trim() || undefined;
  const normalized = normalize(trimmedQuestion);
  const started = Date.now();

  // Respect persisted workspace settings
  const settingsResult = await supabase
    .from("workspace_settings")
    .select("top_k, answer_cache_enabled")
    .eq("workspace_id", CONTEXTCORE_WORKSPACE_ID)
    .maybeSingle();

  const topK = settingsResult.data?.top_k ?? 5;
  const cacheEnabled = settingsResult.data?.answer_cache_enabled ?? true;

  // Build deterministic corpus version fingerprint from active documents + topK + session
  // so repeated questions on unchanged sources hit cache cleanly and any add/delete/update invalidates it.
  const corpusDocsResult = await supabase
    .from("documents")
    .select("id, content_hash, uploaded_at")
    .eq("workspace_id", CONTEXTCORE_WORKSPACE_ID)
    .order("id", { ascending: true });
  if (corpusDocsResult.error) {
    console.warn("[RAG] Failed to fingerprint corpus for cache key:", corpusDocsResult.error.message);
  }
  const corpusDocs = (corpusDocsResult.data ?? []) as Array<{
    id: string;
    content_hash?: string | null;
    uploaded_at?: string | null;
  }>;
  const latestDocTime = corpusDocs.reduce((max, doc) => {
    const ts = doc.uploaded_at ? new Date(doc.uploaded_at).getTime() : 0;
    return Number.isFinite(ts) && ts > max ? ts : max;
  }, 0);
  const corpusFingerprint = hash(
    JSON.stringify({
      docs: corpusDocs.map(d => `${d.id}:${d.content_hash ?? d.uploaded_at ?? ""}`),
      topK,
      session: activeSessionId ?? "all",
    })
  ).slice(0, 16);
  const versionedCacheKey = `v:${corpusFingerprint}::${activeSessionId ?? "all"}::${normalized}`;

  let cacheHit = false;
  let answer = "";
  let citations: Citation[] = [];
  let totalTokens = 0;
  let retrievalLatencyMs = 0;
  let modelUsed = ENV.geminiModel;

  if (cacheEnabled) {
    const cacheResult = await supabase
      .from("answer_cache")
      .select("answer, citations, latency_ms, total_tokens, created_at")
      .eq("workspace_id", CONTEXTCORE_WORKSPACE_ID)
      .eq("corpus_version", 1)
      .eq("normalized_question", versionedCacheKey)
      .maybeSingle();

    if (cacheResult.error) {
      console.warn("[RAG] Answer cache lookup failed:", cacheResult.error.message);
    } else if (cacheResult.data) {
      const cacheCreated = cacheResult.data.created_at
        ? new Date(cacheResult.data.created_at).getTime()
        : 0;
      if (cacheCreated >= latestDocTime) {
        cacheHit = true;
        answer = cacheResult.data.answer;
        citations = Array.isArray(cacheResult.data.citations)
          ? (cacheResult.data.citations as Citation[])
          : [];
        totalTokens = cacheResult.data.total_tokens ?? 0;
        modelUsed = "cache";
      }
    }
  }

  if (!cacheHit) {
    try {
      const retrievalStart = Date.now();
      const retrieved = await retrieveRelevantChunks(trimmedQuestion, topK, activeSessionId);
      retrievalLatencyMs = Date.now() - retrievalStart;

      if (retrieved.length === 0) {
        throw new Error(
          activeSessionId
            ? "No indexed content in this chat session yet. Upload an audio/video file, document, or URL for this session, or switch back to all sources."
            : "No indexed content found yet. Upload an audio/video file, document, or URL first."
        );
      }

      const generated = await generateGroundedAnswer(trimmedQuestion, retrieved);
      answer = generated.answer;
      totalTokens = generated.totalTokens;
      modelUsed = generated.model;
      citations = retrieved.map(toCitation);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      // Record failed query in DB so Admin dashboard reflects real errors
      await supabase.from("queries").insert({
        id: crypto.randomUUID(),
        workspace_id: CONTEXTCORE_WORKSPACE_ID,
        question: trimmedQuestion,
        normalized_question: normalized,
        answer: "",
        status: "failed",
        error_message: message,
        latency_ms: Date.now() - started,
        retrieval_latency_ms: retrievalLatencyMs,
        total_tokens: 0,
        cache_hit: false,
        model: ENV.geminiModel,
      });
      throw error;
    }
  }

  const latencyMs = Math.max(1, Date.now() - started);
  const queryId = crypto.randomUUID();
  const queryResult = await supabase
    .from("queries")
    .insert({
      id: queryId,
      workspace_id: CONTEXTCORE_WORKSPACE_ID,
      question: trimmedQuestion,
      normalized_question: normalized,
      answer,
      status: "answered",
      latency_ms: latencyMs,
      retrieval_latency_ms: retrievalLatencyMs,
      total_tokens: totalTokens,
      cache_hit: cacheHit,
      model: modelUsed,
    })
    .select("id, question, answer, latency_ms, total_tokens, cache_hit, created_at, status, model")
    .single();
  const query = requireData(queryResult, "Saving query") as QueryRow;

  const citationRows = citations
    .filter(c => Boolean(c.documentId))
    .map((citation, index) => ({
      query_id: queryId,
      document_id: citation.documentId,
      rank: index + 1,
      score: citation.score,
      excerpt: citation.excerpt,
      is_demo: false,
    }));
  if (citationRows.length > 0) {
    requireMutation(await supabase.from("query_citations").insert(citationRows), "Saving citations");
  }

  if (!cacheHit && cacheEnabled) {
    await supabase.from("answer_cache").upsert(
      {
        workspace_id: CONTEXTCORE_WORKSPACE_ID,
        corpus_version: 1,
        normalized_question: versionedCacheKey,
        answer,
        citations,
        latency_ms: latencyMs,
        total_tokens: totalTokens,
        expires_at: new Date(Date.now() + 30 * 86400000).toISOString(),
        is_demo: false,
      },
      { onConflict: "workspace_id,corpus_version,normalized_question" }
    );
  }

  requireMutation(
    await supabase.from("activity_events").insert({
      workspace_id: CONTEXTCORE_WORKSPACE_ID,
      event_type: cacheHit ? "cache_hit" : "answer_generated",
      label: cacheHit ? "Answer served from cache" : "Grounded answer generated",
      detail: trimmedQuestion,
      tone: cacheHit ? "info" : "good",
      is_demo: false,
    }),
    "Saving query activity"
  );

  return mapQuery(query, citations);
}

export async function getEvaluations() {
  const supabase = getSupabase();
  const [runResult, caseResult, trendResult] = await Promise.all([
    supabase
      .from("evaluation_runs")
      .select("id, context_precision, faithfulness, answer_relevancy, retrieval_p95_ms, cost_per_request_usd, completed_at, created_at")
      .eq("workspace_id", CONTEXTCORE_WORKSPACE_ID)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle(),
    supabase
      .from("evaluation_cases")
      .select("id, question")
      .eq("workspace_id", CONTEXTCORE_WORKSPACE_ID)
      .eq("active", true)
      .order("created_at", { ascending: true }),
    supabase
      .from("evaluation_daily")
      .select("day, context_precision, faithfulness, answer_relevancy")
      .eq("workspace_id", CONTEXTCORE_WORKSPACE_ID)
      .order("day", { ascending: true })
      .limit(7),
  ]);

  const run = runResult.data;
  const cases = requireData(caseResult, "Loading evaluation cases") as Array<{
    id: string;
    question: string;
  }>;
  const resultRows = run?.id
    ? (
        (
          await supabase
            .from("evaluation_results")
            .select("case_id, context_precision, faithfulness, answer_relevancy, retrieval_latency_ms, status")
            .eq("run_id", run.id)
        ).data ?? []
      )
    : [];
  const trend = requireData(trendResult, "Loading evaluation trend") as Array<{
    day: string;
    context_precision: number;
    faithfulness: number;
    answer_relevancy: number;
  }>;

  return {
    summary: run
      ? {
          contextPrecision: Number(run.context_precision),
          faithfulness: Number(run.faithfulness),
          answerRelevancy: Number(run.answer_relevancy),
          retrievalP95: Number(run.retrieval_p95_ms) / 1000,
          costPerRequest: Number(run.cost_per_request_usd),
          lastRunAt: relativeTime(run.completed_at || run.created_at),
        }
      : null,
    cases: cases.map(item => {
      const score = resultRows.find(result => result.case_id === item.id);
      return {
        id: item.id,
        question: item.question,
        precision: Number(score?.context_precision ?? 0),
        faithfulness: Number(score?.faithfulness ?? 0),
        relevancy: Number(score?.answer_relevancy ?? 0),
        latency: Number(score?.retrieval_latency_ms ?? 0) / 1000,
        status: score?.status ?? "pending",
      };
    }),
    trend: trend.map(row => ({
      day: new Date(`${row.day}T00:00:00Z`).toLocaleDateString("en-US", {
        weekday: "short",
        timeZone: "UTC",
      }),
      precision: Number(row.context_precision) * 100,
      faithfulness: Number(row.faithfulness) * 100,
      relevancy: Number(row.answer_relevancy) * 100,
    })),
  };
}

export async function runEvaluation() {
  const supabase = getSupabase();
  const caseResult = await supabase
    .from("evaluation_cases")
    .select("id, question")
    .eq("workspace_id", CONTEXTCORE_WORKSPACE_ID)
    .eq("active", true)
    .order("created_at", { ascending: true });
  const cases = requireData(caseResult, "Loading evaluation cases") as Array<{
    id: string;
    question: string;
  }>;

  if (cases.length === 0) {
    throw new Error("No active evaluation cases found in public.evaluation_cases. Add test questions first.");
  }

  const startedAt = new Date().toISOString();
  const evalConcurrency = Math.min(2, Math.max(1, Number(process.env.GEMINI_EVAL_CONCURRENCY || "1") || 1));

  const results = await runWithConcurrency(cases, evalConcurrency, async (item, index) => {
    if (index > 0) {
      await new Promise<void>(resolve => setTimeout(resolve, 300));
    }
    const retrievalStart = Date.now();
    const chunks = await retrieveRelevantChunks(item.question, 5);
    const retrievalLatencyMs = Math.max(1, Date.now() - retrievalStart);

    const generated = await generateGroundedAnswer(item.question, chunks);
    const judgement = await judgeRagAnswer(item.question, generated.answer, chunks);
    const passed = judgement.faithfulness >= 0.7 && judgement.answerRelevancy >= 0.7;

    return {
      retrievalLatencyMs,
      row: {
        case_id: item.id,
        context_precision: judgement.contextPrecision,
        faithfulness: judgement.faithfulness,
        answer_relevancy: judgement.answerRelevancy,
        retrieval_latency_ms: retrievalLatencyMs,
        status: (passed ? "passed" : "review") as "passed" | "review",
        totalTokens: generated.totalTokens,
      },
    };
  });

  const latencies = results.map(r => r.retrievalLatencyMs);
  const scoredRows = results.map(r => r.row);

  const avg = (values: number[]) =>
    values.length ? values.reduce((a, b) => a + b, 0) / values.length : 0;

  const sortedLatencies = [...latencies].sort((a, b) => a - b);
  const p95Index = Math.min(
    sortedLatencies.length - 1,
    Math.floor(sortedLatencies.length * 0.95)
  );
  const retrievalP95Ms = sortedLatencies[p95Index] ?? 0;

  const contextPrecision = Number(avg(scoredRows.map(r => r.context_precision)).toFixed(4));
  const faithfulness = Number(avg(scoredRows.map(r => r.faithfulness)).toFixed(4));
  const answerRelevancy = Number(avg(scoredRows.map(r => r.answer_relevancy)).toFixed(4));
  const avgTokens = avg(scoredRows.map(r => r.totalTokens));
  // Approximate blended Gemini Flash cost estimate based on actual measured tokens
  const costPerRequestUsd = Number(((avgTokens / 1_000_000) * 0.35).toFixed(6));

  const runId = crypto.randomUUID();
  const completedAt = new Date().toISOString();

  const runResult = await supabase
    .from("evaluation_runs")
    .insert({
      id: runId,
      workspace_id: CONTEXTCORE_WORKSPACE_ID,
      status: "completed",
      case_count: scoredRows.length,
      context_precision: contextPrecision,
      faithfulness,
      answer_relevancy: answerRelevancy,
      retrieval_p95_ms: retrievalP95Ms,
      cost_per_request_usd: costPerRequestUsd,
      started_at: startedAt,
      completed_at: completedAt,
      is_demo: false,
    })
    .select("id, case_count, completed_at, context_precision, faithfulness, answer_relevancy, retrieval_p95_ms, cost_per_request_usd")
    .single();
  const run = requireData(runResult, "Saving evaluation run") as {
    id: string;
    case_count: number;
    completed_at: string;
    context_precision: number;
    faithfulness: number;
    answer_relevancy: number;
    retrieval_p95_ms: number;
    cost_per_request_usd: number;
  };

  requireMutation(
    await supabase.from("evaluation_results").insert(
      scoredRows.map(({ totalTokens: _tokens, ...row }) => ({
        run_id: runId,
        ...row,
      }))
    ),
    "Saving evaluation results"
  );

  const today = new Date().toISOString().slice(0, 10);
  await supabase.from("evaluation_daily").upsert(
    {
      workspace_id: CONTEXTCORE_WORKSPACE_ID,
      day: today,
      context_precision: contextPrecision,
      faithfulness,
      answer_relevancy: answerRelevancy,
      is_demo: false,
    },
    { onConflict: "workspace_id,day" }
  );

  requireMutation(
    await supabase.from("activity_events").insert({
      workspace_id: CONTEXTCORE_WORKSPACE_ID,
      event_type: "evaluation_completed",
      label: "Evaluation completed",
      detail: `${run.case_count} cases · ${(Number(run.faithfulness) * 100).toFixed(1)}% faithfulness`,
      tone: "good",
      is_demo: false,
    }),
    "Saving evaluation activity"
  );

  return {
    id: run.id,
    cases: run.case_count,
    completedAt: "Just now",
    contextPrecision: Number(run.context_precision),
    faithfulness: Number(run.faithfulness),
    answerRelevancy: Number(run.answer_relevancy),
    retrievalP95: Number(run.retrieval_p95_ms) / 1000,
    costPerRequest: Number(run.cost_per_request_usd),
  };
}

export async function getAdminMetrics() {
  const overview = await getOverview();
  const supabase = getSupabase();
  const [failureResult, allQueriesResult] = await Promise.all([
    supabase
      .from("queries")
      .select("id, question, error_message, status, created_at")
      .eq("workspace_id", CONTEXTCORE_WORKSPACE_ID)
      .eq("status", "failed")
      .order("created_at", { ascending: false })
      .limit(10),
    supabase
      .from("queries")
      .select("cache_hit, status, latency_ms")
      .eq("workspace_id", CONTEXTCORE_WORKSPACE_ID)
      .limit(1000),
  ]);

  const failures = (failureResult.data ?? []).map(row => ({
    id: row.id,
    endpoint: "workspace.ask",
    message: row.error_message ?? "Request failed",
    status: "blocked",
    at: relativeTime(row.created_at),
    retries: 0,
  }));

  const rows = allQueriesResult.data ?? [];
  const total = rows.length;
  const cachedCount = rows.filter(q => q.cache_hit).length;
  const failedCount = rows.filter(q => q.status === "failed").length;
  const liveCount = Math.max(0, total - cachedCount - failedCount);

  const pct = (count: number) => (total > 0 ? Math.round((count / total) * 100) : 0);

  const latencies = rows
    .map(r => Number(r.latency_ms ?? 0))
    .filter(n => n > 0)
    .sort((a, b) => a - b);
  const p95Ms = latencies.length ? latencies[Math.floor((latencies.length - 1) * 0.95)] : 0;

  const totalUsageRequests = overview.apiUsage.reduce((sum, d) => sum + d.requests, 0);
  const totalEstimatedCost = overview.tokenUsage.reduce((sum, d) => sum + d.cost, 0);

  return {
    ...overview,
    summary: {
      totalRequests: totalUsageRequests || total,
      cacheHitRate: total > 0 ? Math.round((cachedCount / total) * 100) : 0,
      p95Latency: Number((p95Ms / 1000).toFixed(2)),
      estimatedCostUsd: Number(totalEstimatedCost.toFixed(4)),
    },
    failures,
    providers: [
      { name: "Gemini LLM", value: pct(liveCount), color: "cyan" },
      { name: "Cached answers", value: pct(cachedCount), color: "violet" },
      { name: "Failed requests", value: pct(failedCount), color: "amber" },
    ],
  };
}

export async function getSettings() {
  const result = await getSupabase()
    .from("workspace_settings")
    .select("top_k, answer_cache_enabled, evaluation_telemetry_enabled, notifications_enabled, theme")
    .eq("workspace_id", CONTEXTCORE_WORKSPACE_ID)
    .single();
  return requireData(result, "Loading workspace settings");
}

export async function updateSettings(input: {
  topK: number;
  notifications: boolean;
  answerCacheEnabled: boolean;
  evaluationTelemetryEnabled: boolean;
  theme?: "light" | "dark";
}) {
  const result = await getSupabase()
    .from("workspace_settings")
    .upsert({
      workspace_id: CONTEXTCORE_WORKSPACE_ID,
      top_k: input.topK,
      notifications_enabled: input.notifications,
      answer_cache_enabled: input.answerCacheEnabled,
      evaluation_telemetry_enabled: input.evaluationTelemetryEnabled,
      ...(input.theme ? { theme: input.theme } : {}),
      is_demo: false,
    })
    .select("top_k, answer_cache_enabled, evaluation_telemetry_enabled, notifications_enabled, theme")
    .single();
  return requireData(result, "Saving workspace settings");
}

export async function resetWorkspace(): Promise<{
  deletedDocuments: number;
  deletedChunks: number;
  deletedQueries: number;
}> {
  const supabase = getSupabase();

  const [docCount, chunkCount, queryCount] = await Promise.all([
    countRows("documents"),
    countRows("document_chunks"),
    countRows("queries"),
  ]);

  // Delete in FK-safe order for the active workspace
  const queryRowsResult = await supabase
    .from("queries")
    .select("id")
    .eq("workspace_id", CONTEXTCORE_WORKSPACE_ID);
  if (queryRowsResult.error) {
    throw new Error(
      `Loading queries to delete failed: ${formatSupabaseError(queryRowsResult.error, queryRowsResult.status, queryRowsResult.statusText)}`
    );
  }
  const queryIds = (queryRowsResult.data ?? []).map(row => row.id as string);
  if (queryIds.length > 0) {
    requireMutation(
      await supabase.from("query_citations").delete().in("query_id", queryIds),
      "Deleting query citations"
    );
  }

  requireMutation(
    await supabase.from("answer_cache").delete().eq("workspace_id", CONTEXTCORE_WORKSPACE_ID),
    "Deleting answer cache"
  );
  requireMutation(
    await supabase.from("queries").delete().eq("workspace_id", CONTEXTCORE_WORKSPACE_ID),
    "Deleting queries"
  );
  requireMutation(
    await supabase.from("document_chunks").delete().eq("workspace_id", CONTEXTCORE_WORKSPACE_ID),
    "Deleting document chunks"
  );
  requireMutation(
    await supabase.from("documents").delete().eq("workspace_id", CONTEXTCORE_WORKSPACE_ID),
    "Deleting documents"
  );
  requireMutation(
    await supabase.from("activity_events").delete().eq("workspace_id", CONTEXTCORE_WORKSPACE_ID),
    "Deleting activity events"
  );

  return {
    deletedDocuments: docCount,
    deletedChunks: chunkCount,
    deletedQueries: queryCount,
  };
}
