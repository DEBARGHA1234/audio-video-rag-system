import { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  ArrowUpRight,
  Check,
  ClipboardPaste,
  Clock,
  CloudUpload,
  FileText,
  Film,
  Link2,
  Loader2,
  MessageSquare,
  Mic,
  Paperclip,
  Search,
  Sparkles,
  UploadCloud,
  X,
  Zap,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import AppShell, { FOCUS_ASK_EVENT, StatusPill } from "@/components/AppShell";
import { MetricCard } from "@/components/MetricCard";
import { useWorkspaceSession } from "@/contexts/SessionContext";
import { apiUrl } from "@/lib/api";
import { trpc } from "@/lib/trpc";
import { cn } from "@/lib/utils";

const ACCEPT_EXTENSIONS =
  ".pdf,.docx,.md,.markdown,.csv,.json,.txt,.mp3,.wav,.m4a,.aac,.ogg,.flac,.opus,.mp4,.mov,.mkv,.avi,.mpeg,.mpg,.3gp,.webm";

interface UploadResponse {
  document: { id: string; name: string; kind: string; chunks: number };
  chunkCount: number;
  segmentCount: number;
  language?: string;
  durationSec?: number;
  transcriptionMethod?: string;
  ffmpegUsed: boolean;
  storageWarning?: string;
  error?: string;
}

interface IndexingEstimate {
  minSec: number;
  maxSec: number;
  plus?: boolean;
  chunks: number | null;
  detail: string;
}

function formatDurationShort(seconds: number): string {
  const s = Math.max(1, Math.round(seconds));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return rem === 0 ? `${m}m` : `${m}m ${rem}s`;
}

function formatElapsedClock(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${m}:${String(rem).padStart(2, "0")}`;
}

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function isMediaFile(file: File): { isVideo: boolean; isAudio: boolean } {
  const isVideo =
    file.type.startsWith("video/") || /\.(mp4|mov|mkv|avi|mpeg|mpg|3gp|webm|m4v)$/i.test(file.name);
  const isAudio =
    file.type.startsWith("audio/") || /\.(mp3|wav|m4a|aac|ogg|flac|opus)$/i.test(file.name);
  return { isVideo, isAudio };
}

function isYouTubeOrVideoUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw.trim());
    const host = parsed.hostname.toLowerCase().replace(/^(www|m|music)\./, "");
    if (
      host === "youtu.be" ||
      host === "youtube.com" ||
      host === "youtube-nocookie.com" ||
      host === "vimeo.com"
    ) {
      return true;
    }
    return /\.(mp4|mov|webm|mkv|avi|m4v)(\?|$)/i.test(parsed.pathname);
  } catch {
    return false;
  }
}

function estimateFileIndexing(file: File, mediaDurationSec: number | null): IndexingEstimate {
  const { isVideo, isAudio } = isMediaFile(file);
  const ext = file.name.split(".").pop()?.toLowerCase() ?? "";

  if (isAudio || isVideo) {
    if (mediaDurationSec && mediaDurationSec > 0) {
      const minSec = Math.max(4, Math.round(mediaDurationSec * 0.25));
      const maxSec = Math.max(minSec + 3, Math.round(mediaDurationSec * 0.6));
      const approxChunks = Math.max(1, Math.ceil((mediaDurationSec * 2.5) / 140));
      return {
        minSec,
        maxSec,
        chunks: approxChunks,
        detail: `${isVideo ? "video" : "audio"} (${formatDurationShort(mediaDurationSec)}) transcription & chunking`,
      };
    }
    const sizeMb = Math.max(0.1, file.size / (1024 * 1024));
    const minSec = Math.max(5, Math.round(sizeMb * 10));
    const maxSec = Math.max(minSec + 5, Math.round(sizeMb * 30));
    const approxChunks = Math.max(1, Math.round(sizeMb * 4));
    return {
      minSec,
      maxSec,
      chunks: approxChunks,
      detail: `${isVideo ? "video" : "audio"} transcription & chunking`,
    };
  }

  if (ext === "pdf" || ext === "docx") {
    const units = Math.max(0.5, file.size / (100 * 1024));
    const minSec = Math.max(4, Math.round(units * 4));
    const maxSec = Math.max(minSec + 4, Math.round(units * 15));
    const approxChunks = Math.max(1, Math.round(units * 6));
    return {
      minSec,
      maxSec,
      chunks: approxChunks,
      detail: "parsing, chunking & embeddings",
    };
  }

  const units = Math.max(0.4, file.size / 5000);
  const minSec = Math.max(2, Math.round(units * 2));
  const maxSec = Math.max(minSec + 2, Math.round(units * 8));
  const approxChunks = Math.max(1, Math.ceil(file.size / 1000));
  return {
    minSec,
    maxSec,
    chunks: approxChunks,
    detail: "chunking & Gemini embeddings",
  };
}

function estimatePasteIndexing(raw: string): IndexingEstimate | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  if (/^https?:\/\//i.test(trimmed)) {
    if (isYouTubeOrVideoUrl(trimmed)) {
      return {
        minSec: 15,
        maxSec: 60,
        plus: true,
        chunks: null,
        detail: "captions or yt-dlp + Gemini transcription",
      };
    }
    return {
      minSec: 5,
      maxSec: 15,
      chunks: null,
      detail: "web fetch, chunking & embeddings",
    };
  }

  const words = trimmed.split(/\s+/).filter(Boolean).length;
  const approxChunks = Math.max(1, Math.ceil(words / 150));
  const units = Math.max(0.5, trimmed.length / 5000);
  const minSec = Math.max(2, Math.round(units * 2));
  const maxSec = Math.max(minSec + 2, Math.round(units * 8));
  return {
    minSec,
    maxSec,
    chunks: approxChunks,
    detail: "chunking & Gemini embeddings",
  };
}

function formatEstimateBadge(estimate: IndexingEstimate): string {
  const rangeText =
    estimate.minSec === estimate.maxSec
      ? `~${formatDurationShort(estimate.minSec)}`
      : `~${formatDurationShort(estimate.minSec)}–${formatDurationShort(estimate.maxSec)}${estimate.plus ? "+" : ""}`;
  const chunkText = estimate.chunks ? ` · ~${estimate.chunks} chunk${estimate.chunks === 1 ? "" : "s"}` : "";
  return `Est. ${rangeText}${chunkText}`;
}

export default function Home() {
  const { activeSessionId, resetNonce, clearSessionScope } = useWorkspaceSession();
  const overview = trpc.workspace.overview.useQuery();
  const ingest = trpc.workspace.ingest.useMutation({
    onSuccess: doc => {
      toast.success("Source indexed", {
        description: `${doc.name} · ${doc.chunks} embedded chunk${doc.chunks === 1 ? "" : "s"}.`,
      });
      setSourceInput("");
      setUploadError(null);
      overview.refetch();
    },
    onError: error => {
      setUploadError(error.message);
      toast.error("Could not index source", { description: error.message });
    },
  });
  const ask = trpc.workspace.ask.useMutation({
    onSuccess: () => {
      setAskError(null);
      overview.refetch();
    },
    onError: error => {
      setAskError(error.message);
      toast.error("Question failed", { description: error.message });
    },
  });

  const [sourceInput, setSourceInput] = useState("");
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [mediaDurationSec, setMediaDurationSec] = useState<number | null>(null);
  const [activeEstimate, setActiveEstimate] = useState<IndexingEstimate | null>(null);
  const [indexingElapsedSec, setIndexingElapsedSec] = useState(0);
  const [question, setQuestion] = useState("");
  const [dragging, setDragging] = useState(false);
  const [sourceMode, setSourceMode] = useState<"paste" | "file">("file");
  const [uploading, setUploading] = useState(false);
  const [uploadStage, setUploadStage] = useState<string | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [askError, setAskError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const queryInputRef = useRef<HTMLTextAreaElement>(null);

  const isBusyIngesting = ingest.isPending || uploading;

  const fileEstimate = useMemo(
    () => (selectedFile ? estimateFileIndexing(selectedFile, mediaDurationSec) : null),
    [selectedFile, mediaDurationSec]
  );
  const pasteEstimate = useMemo(() => estimatePasteIndexing(sourceInput), [sourceInput]);

  useEffect(() => {
    if (!selectedFile) {
      setMediaDurationSec(null);
      return;
    }
    const { isVideo, isAudio } = isMediaFile(selectedFile);
    if (!isVideo && !isAudio) {
      setMediaDurationSec(null);
      return;
    }
    const objectUrl = URL.createObjectURL(selectedFile);
    const el = document.createElement(isVideo ? "video" : "audio");
    el.preload = "metadata";
    const onLoaded = () => {
      if (Number.isFinite(el.duration) && el.duration > 0) {
        setMediaDurationSec(el.duration);
      }
      URL.revokeObjectURL(objectUrl);
    };
    const onError = () => {
      URL.revokeObjectURL(objectUrl);
    };
    el.addEventListener("loadedmetadata", onLoaded, { once: true });
    el.addEventListener("error", onError, { once: true });
    el.src = objectUrl;
    return () => {
      el.removeEventListener("loadedmetadata", onLoaded);
      el.removeEventListener("error", onError);
      URL.revokeObjectURL(objectUrl);
    };
  }, [selectedFile]);

  useEffect(() => {
    if (!isBusyIngesting) {
      setIndexingElapsedSec(0);
      setActiveEstimate(null);
      return;
    }
    const started = Date.now();
    const timer = window.setInterval(() => {
      setIndexingElapsedSec(Math.floor((Date.now() - started) / 1000));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [isBusyIngesting]);

  useEffect(() => {
    const onFocusAsk = () => {
      const el = queryInputRef.current;
      if (!el) return;
      el.scrollIntoView({ behavior: "smooth", block: "center" });
      el.focus({ preventScroll: true });
    };
    window.addEventListener(FOCUS_ASK_EVENT, onFocusAsk);
    return () => window.removeEventListener(FOCUS_ASK_EVENT, onFocusAsk);
  }, []);

  useEffect(() => {
    if (resetNonce === 0) return;
    setQuestion("");
    setSourceInput("");
    setSelectedFile(null);
    setMediaDurationSec(null);
    setActiveEstimate(null);
    setAskError(null);
    setUploadError(null);
    ask.reset();
    ingest.reset();
    if (fileInputRef.current) fileInputRef.current.value = "";
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resetNonce]);

  const stageFile = (file?: File) => {
    if (!file) return;
    setUploadError(null);
    setMediaDurationSec(null);
    setSelectedFile(file);
    setSourceMode("file");
  };

  const clearSelectedFile = () => {
    setSelectedFile(null);
    setMediaDurationSec(null);
    setUploadError(null);
    if (fileInputRef.current) fileInputRef.current.value = "";
  };

  const handleFileUpload = async (fileToUpload?: File) => {
    const file = fileToUpload ?? selectedFile;
    if (!file) return;
    setUploadError(null);
    setActiveEstimate(estimateFileIndexing(file, mediaDurationSec));
    setUploading(true);
    const { isVideo, isAudio } = isMediaFile(file);
    setUploadStage(
      isVideo
        ? `Uploading & transcribing video "${file.name}"…`
        : isAudio
          ? `Uploading & transcribing audio "${file.name}"…`
          : `Extracting, chunking & embedding "${file.name}"…`
    );

    try {
      const params = new URLSearchParams({
        name: file.name,
        mimeType: file.type || "application/octet-stream",
        ...(activeSessionId ? { sessionId: activeSessionId } : {}),
      });
      const resp = await fetch(apiUrl(`/api/upload?${params.toString()}`), {
        method: "POST",
        credentials: "include",
        headers: {
          "Content-Type": file.type || "application/octet-stream",
        },
        body: file,
      });

      const payload = (await resp.json().catch(() => ({}))) as UploadResponse;
      if (!resp.ok) {
        throw new Error(payload.error || `Upload failed (HTTP ${resp.status})`);
      }

      const details = [
        `${payload.chunkCount} embedded chunks`,
        payload.segmentCount > 0 ? `${payload.segmentCount} transcript segments` : null,
        payload.language ? `lang: ${payload.language}` : null,
        payload.ffmpegUsed ? "ffmpeg extracted" : null,
      ]
        .filter(Boolean)
        .join(" · ");

      toast.success(`${payload.document.kind} indexed`, {
        description: `${payload.document.name} · ${details}`,
      });

      if (payload.storageWarning) {
        toast.warning("Storage archival warning", { description: payload.storageWarning });
      }

      setSelectedFile(null);
      setMediaDurationSec(null);
      if (fileInputRef.current) fileInputRef.current.value = "";
      overview.refetch();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      setUploadError(message);
      toast.error("File processing failed", { description: message });
    } finally {
      setUploading(false);
      setUploadStage(null);
    }
  };

  const submitSource = () => {
    const trimmed = sourceInput.trim();
    if (!trimmed) {
      toast.info("Paste a link or some text first");
      return;
    }
    setUploadError(null);
    setActiveEstimate(estimatePasteIndexing(trimmed));
    const isUrl = /^https?:\/\//i.test(trimmed);
    ingest.mutate({
      source: trimmed,
      content: isUrl ? undefined : trimmed,
      kind: isUrl ? "URL" : "TXT",
      sessionId: activeSessionId ?? undefined,
    });
  };

  const submitQuestion = () => {
    if (!question.trim()) return;
    setAskError(null);
    ask.mutate({
      question: question.trim(),
      sessionId: activeSessionId ?? undefined,
    });
  };

  const latestAnswer = ask.data;
  const data = overview.data;

  const statusTone = data?.health.geminiConfigured ? "good" : "warn";
  const statusLabel = overview.isError
    ? "Backend error"
    : !data
      ? "Checking status…"
      : data.health.geminiConfigured
        ? "Gemini RAG ready"
        : "GEMINI_API_KEY missing";

  return (
    <AppShell>
      <div className="space-y-8">
        <section className="hero-grid">
          <div>
            <p className="eyebrow text-[var(--cyan-ink)]">Workspace / grounded intelligence</p>
            <h2 className="mt-3 max-w-3xl text-4xl font-semibold leading-[1.04] tracking-[-0.055em] text-[var(--ink)] sm:text-6xl">
              Ask the corpus,
              <br />
              <span className="text-[var(--cyan-ink)]">not the guess.</span>
            </h2>
            <p className="mt-5 max-w-xl text-base leading-7 text-[var(--muted)]">
              Upload audio, video, PDFs, DOCX files, notes, or URLs. Every file is transcribed or extracted, chunked, embedded with Gemini, and answered strictly from your sources.
            </p>
            <div className="mt-6 flex flex-wrap items-center gap-3">
              <StatusPill label={statusLabel} tone={overview.isError ? "bad" : statusTone} />
              <span className="text-xs text-[var(--muted)]">
                {data ? `${data.corpus.chunks.toLocaleString()} chunks ready for retrieval` : "Loading corpus…"}
              </span>
            </div>
            {activeSessionId && (
              <div className="mt-4 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-cyan-500/30 bg-cyan-500/10 px-3.5 py-2.5 text-xs text-[var(--cyan-ink)]">
                <span>
                  New chat session active — RAG queries only search sources uploaded in this session.
                </span>
                <button
                  type="button"
                  onClick={() => {
                    clearSessionScope();
                    toast.info("Switched back to all workspace sources");
                  }}
                  className="cursor-pointer font-semibold underline underline-offset-2 hover:opacity-80"
                >
                  Use all sources
                </button>
              </div>
            )}
            {overview.isError && (
              <div className="mt-4 flex items-start gap-2 rounded-xl border border-red-500/30 bg-red-500/10 p-3 text-xs text-red-600 dark:text-red-400">
                <AlertCircle size={15} className="mt-0.5 shrink-0" />
                <span>Could not load workspace data: {overview.error.message}</span>
              </div>
            )}
          </div>
          <div className="hero-signal hidden lg:block">
            <div className="signal-orbit orbit-one" />
            <div className="signal-orbit orbit-two" />
            <div className="signal-core">
              <Sparkles size={23} />
            </div>
            <span className="signal-label signal-label-a">
              {data ? `DOCS / ${data.corpus.indexed}` : "DOCS / —"}
            </span>
            <span className="signal-label signal-label-b">
              {data?.health.geminiConfigured ? "RAG / LIVE" : "RAG / NO KEY"}
            </span>
            <span className="signal-label signal-label-c">
              {data ? `CACHE / ${data.metrics.cacheHitRate}%` : "CACHE / —"}
            </span>
          </div>
        </section>

        <section className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          <MetricCard
            label="Indexed sources"
            value={data ? data.metrics.documents.toLocaleString() : "—"}
            note="Across the active workspace"
            icon={<FileText size={16} />}
            tone="cyan"
            loading={overview.isLoading}
          />
          <MetricCard
            label="Questions answered"
            value={data ? data.metrics.queries.toLocaleString() : "—"}
            note="Logged in Supabase"
            icon={<MessageSquare size={16} />}
            tone="violet"
            loading={overview.isLoading}
          />
          <MetricCard
            label="Avg retrieval"
            value={data ? `${data.metrics.avgLatency.toFixed(2)}s` : "—"}
            note="Measured live latency"
            icon={<Zap size={16} />}
            tone="amber"
            loading={overview.isLoading}
          />
          <MetricCard
            label="Cache hit rate"
            value={data ? `${data.metrics.cacheHitRate}%` : "—"}
            note="Verified query cache hits"
            icon={<Search size={16} />}
            tone="coral"
            loading={overview.isLoading}
          />
        </section>

        <section className="grid gap-5 xl:grid-cols-[minmax(0,1.16fr)_minmax(330px,0.84fr)]">
          <div className="panel overflow-hidden">
            <div className="flex flex-col justify-between gap-4 border-b border-[var(--line)] p-5 sm:flex-row sm:items-center sm:p-6">
              <div>
                <p className="eyebrow">01 / add context</p>
                <h3 className="mt-1 text-lg font-semibold tracking-[-0.025em]">Bring in a source</h3>
              </div>
              <div className="flex rounded-lg bg-[var(--subtle)] p-1">
                <button
                  className={cn("tab-button", sourceMode === "file" && "tab-button-active")}
                  onClick={() => setSourceMode("file")}
                >
                  <Paperclip size={14} /> Files / Media
                </button>
                <button
                  className={cn("tab-button", sourceMode === "paste" && "tab-button-active")}
                  onClick={() => setSourceMode("paste")}
                >
                  <ClipboardPaste size={14} /> Paste / URL
                </button>
              </div>
            </div>
            <div className="p-5 sm:p-6">
              <div
                className={cn("drop-zone", dragging && "drop-zone-active")}
                onDragOver={event => {
                  event.preventDefault();
                  setDragging(true);
                }}
                onDragLeave={() => setDragging(false)}
                onDrop={event => {
                  event.preventDefault();
                  setDragging(false);
                  stageFile(event.dataTransfer.files?.[0]);
                }}
              >
                <div className="drop-icon">
                  {isBusyIngesting ? (
                    <Loader2 className="animate-spin" size={22} />
                  ) : sourceMode === "paste" ? (
                    <Link2 size={22} />
                  ) : (
                    <CloudUpload size={22} />
                  )}
                </div>
                <div>
                  <p className="text-sm font-semibold">
                    {uploadStage
                      ? uploadStage
                      : ingest.isPending
                        ? "Fetching, chunking, and embedding…"
                        : dragging
                          ? "Drop it here"
                          : sourceMode === "paste"
                            ? "Paste a URL, note, or transcript"
                            : "Drop audio, video, or documents here"}
                  </p>
                  <p className="mt-1 text-xs leading-5 text-[var(--muted)]">
                    {sourceMode === "paste"
                      ? "URLs are fetched server-side; text is chunked and embedded via Gemini."
                      : "Audio (MP3, WAV, M4A, AAC, OGG, FLAC), Video (MP4, MOV, MKV, AVI, WebM), PDF, DOCX, MD, CSV, JSON, TXT (up to 200 MB)."}
                  </p>
                </div>
                <input
                  ref={fileInputRef}
                  type="file"
                  className="sr-only"
                  accept={ACCEPT_EXTENSIONS}
                  onChange={event => stageFile(event.target.files?.[0])}
                />
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => fileInputRef.current?.click()}
                  disabled={isBusyIngesting}
                >
                  {sourceMode === "paste" ? "Browse files" : selectedFile ? "Change file" : "Choose file"}
                </Button>
              </div>

              {sourceMode === "file" && selectedFile && !isBusyIngesting && fileEstimate && (
                <div className="mt-4 rounded-xl border border-[var(--line)] bg-[var(--subtle)]/70 p-3.5">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-xs font-semibold text-[var(--ink)]">
                        {selectedFile.name}
                      </p>
                      <p className="mt-0.5 text-[11px] text-[var(--muted)]">
                        {formatFileSize(selectedFile.size)}
                        {mediaDurationSec ? ` · ${formatDurationShort(mediaDurationSec)} duration` : ""}
                        {` · ${fileEstimate.detail}`}
                      </p>
                    </div>
                    <div className="flex shrink-0 items-center gap-2">
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={clearSelectedFile}
                        aria-label="Remove selected file"
                      >
                        <X size={14} /> Clear
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        onClick={() => void handleFileUpload(selectedFile)}
                      >
                        <UploadCloud size={15} /> Index source
                      </Button>
                    </div>
                  </div>
                  <div className="mt-2.5 flex flex-wrap items-center gap-2">
                    <span className="inline-flex items-center gap-1.5 rounded-full border border-[var(--cyan)]/30 bg-[var(--cyan)]/10 px-2.5 py-1 font-mono text-[11px] font-medium text-[var(--cyan-ink)]">
                      <Clock size={12} />
                      {formatEstimateBadge(fileEstimate)}
                    </span>
                    <span className="text-[11px] text-[var(--muted)]">
                      Estimated wait (varies by API speed &amp; file complexity)
                    </span>
                  </div>
                </div>
              )}

              {isBusyIngesting && activeEstimate && (
                <div className="mt-4 rounded-xl border border-[var(--cyan)]/35 bg-[var(--cyan)]/10 p-3.5">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <span className="flex items-center gap-2 font-medium text-[var(--cyan-ink)]">
                      <Loader2 className="animate-spin" size={14} />
                      {uploadStage || "Fetching, chunking & embedding…"}
                    </span>
                    <span className="font-mono text-[11px] text-[var(--ink)]">
                      {formatElapsedClock(indexingElapsedSec)} elapsed
                      {indexingElapsedSec < activeEstimate.maxSec
                        ? ` · ~${formatDurationShort(activeEstimate.maxSec - indexingElapsedSec)} left`
                        : " · finishing up…"}
                    </span>
                  </div>
                  <div className="mt-2.5 h-1.5 overflow-hidden rounded-full bg-[var(--subtle)]">
                    <div
                      className="h-full rounded-full bg-[var(--cyan)] transition-all duration-700"
                      style={{
                        width: `${Math.min(
                          95,
                          Math.max(8, Math.round((indexingElapsedSec / Math.max(1, (activeEstimate.minSec + activeEstimate.maxSec) / 2)) * 100))
                        )}%`,
                      }}
                    />
                  </div>
                  <p className="mt-2 text-[11px] text-[var(--muted)]">
                    {formatEstimateBadge(activeEstimate)} · {activeEstimate.detail}
                  </p>
                </div>
              )}

              {uploadError && (
                <div className="mt-4 flex items-start gap-2 rounded-xl border border-red-500/30 bg-red-500/10 p-3 text-xs text-red-600 dark:text-red-400">
                  <AlertCircle size={15} className="mt-0.5 shrink-0" />
                  <span>{uploadError}</span>
                </div>
              )}

              {sourceMode === "paste" && (
                <div className="mt-4">
                  <textarea
                    value={sourceInput}
                    onChange={event => setSourceInput(event.target.value)}
                    onKeyDown={event => {
                      if ((event.metaKey || event.ctrlKey) && event.key === "Enter") submitSource();
                    }}
                    placeholder="https://… or paste the source text you want to index"
                    className="textarea min-h-[92px]"
                    aria-label="Paste a link or source text"
                  />
                  {pasteEstimate && !isBusyIngesting && (
                    <div className="mt-2.5 flex flex-wrap items-center gap-2">
                      <span className="inline-flex items-center gap-1.5 rounded-full border border-[var(--cyan)]/30 bg-[var(--cyan)]/10 px-2.5 py-1 font-mono text-[11px] font-medium text-[var(--cyan-ink)]">
                        <Clock size={12} />
                        {formatEstimateBadge(pasteEstimate)}
                      </span>
                      <span className="text-[11px] text-[var(--muted)]">
                        {pasteEstimate.detail}
                      </span>
                    </div>
                  )}
                  <div className="mt-3 flex items-center justify-between gap-3">
                    <span className="text-[11px] text-[var(--muted)]">⌘ / Ctrl + Enter to index</span>
                    <Button size="sm" onClick={submitSource} disabled={isBusyIngesting || !sourceInput.trim()}>
                      <UploadCloud size={15} /> Index source
                    </Button>
                  </div>
                </div>
              )}
            </div>
          </div>

          <div className="panel flex flex-col overflow-hidden">
            <div className="border-b border-[var(--line)] p-5 sm:p-6">
              <p className="eyebrow">02 / ask the corpus</p>
              <h3 className="mt-1 text-lg font-semibold tracking-[-0.025em]">What do you want to know?</h3>
            </div>
            <div className="flex flex-1 flex-col p-5 sm:p-6">
              <div className="query-box">
                <textarea
                  id="ask-corpus-textarea"
                  ref={queryInputRef}
                  value={question}
                  onChange={event => setQuestion(event.target.value)}
                  onKeyDown={event => {
                    if ((event.metaKey || event.ctrlKey) && event.key === "Enter") submitQuestion();
                  }}
                  placeholder="Ask a question grounded in your transcripts or documents…"
                  className="min-h-[100px] w-full resize-none bg-transparent text-sm leading-6 outline-none placeholder:text-[var(--muted)]"
                  aria-label="Ask a question"
                />
                <div className="mt-4 flex items-center justify-between">
                  <span className="flex items-center gap-2 text-[11px] text-[var(--muted)]">
                    <span className="status-dot bg-[var(--cyan)]" />{" "}
                    {ask.isPending ? "Embedding & retrieving…" : "Real vector similarity + citations"}
                  </span>
                  <Button size="sm" onClick={submitQuestion} disabled={ask.isPending || !question.trim()}>
                    {ask.isPending ? <Loader2 className="animate-spin" size={15} /> : <ArrowUpRight size={15} />} Ask
                  </Button>
                </div>
              </div>
              {askError && (
                <div className="mt-4 flex items-start gap-2 rounded-xl border border-red-500/30 bg-red-500/10 p-3 text-xs text-red-600 dark:text-red-400">
                  <AlertCircle size={15} className="mt-0.5 shrink-0" />
                  <span>{askError}</span>
                </div>
              )}
              <div className="mt-5 flex flex-wrap items-center gap-2 text-[11px] text-[var(--muted)]">
                <span className="inline-flex items-center gap-1.5 rounded-md border border-[var(--line)] px-2 py-1">
                  <Mic size={12} /> Audio transcription
                </span>
                <span className="inline-flex items-center gap-1.5 rounded-md border border-[var(--line)] px-2 py-1">
                  <Film size={12} /> Video transcription
                </span>
                <span className="inline-flex items-center gap-1.5 rounded-md border border-[var(--line)] px-2 py-1">
                  <FileText size={12} /> PDF / DOCX / URL
                </span>
              </div>
            </div>
          </div>
        </section>

        <section className="grid gap-5 xl:grid-cols-[minmax(0,1.16fr)_minmax(330px,0.84fr)]">
          <div className="panel min-h-[285px] overflow-hidden">
            <div className="flex items-center justify-between border-b border-[var(--line)] p-5 sm:p-6">
              <div>
                <p className="eyebrow">03 / evidence trail</p>
                <h3 className="mt-1 text-lg font-semibold tracking-[-0.025em]">
                  {latestAnswer ? "Latest grounded answer" : "Your answer will land here"}
                </h3>
              </div>
              {latestAnswer && <StatusPill label={`${latestAnswer.latency.toFixed(2)}s`} tone="info" />}
            </div>
            {latestAnswer ? (
              <div className="p-5 sm:p-6">
                <p className="max-w-3xl whitespace-pre-wrap text-base leading-7 text-[var(--ink)]">
                  {latestAnswer.answer}
                </p>
                <div className="mt-6 grid gap-3 sm:grid-cols-2">
                  {latestAnswer.citations.map((citation, idx) => (
                    <div key={`${citation.documentId}-${citation.chunk}-${idx}`} className="evidence-card">
                      <div className="flex items-center justify-between gap-2">
                        <span className="evidence-kind">
                          <FileText size={12} /> {citation.chunk}
                          {citation.startTimestamp && citation.endTimestamp
                            ? ` · ${citation.startTimestamp}–${citation.endTimestamp}`
                            : ""}
                        </span>
                        <span className="font-mono text-[10px] text-[var(--cyan-ink)]">
                          {Math.round(citation.score * 100)}%
                        </span>
                      </div>
                      <p className="mt-3 truncate text-xs font-semibold">{citation.document}</p>
                      <p className="mt-2 line-clamp-3 text-xs leading-5 text-[var(--muted)]">
                        {citation.excerpt}
                      </p>
                    </div>
                  ))}
                </div>
                <div className="mt-5 flex flex-wrap items-center gap-4 border-t border-[var(--line)] pt-4 text-[11px] text-[var(--muted)]">
                  <span>{latestAnswer.tokens} tokens</span>
                  <span>•</span>
                  <span>{latestAnswer.cacheHit ? "Retrieved from cache" : `Model: ${latestAnswer.model ?? "gemini"}`}</span>
                  <span>•</span>
                  <span>{latestAnswer.citations.length} citations</span>
                </div>
              </div>
            ) : (
              <div className="flex min-h-[220px] flex-col items-center justify-center px-6 text-center">
                <div className="empty-icon">
                  <Sparkles size={19} />
                </div>
                <p className="mt-4 text-sm font-medium">Ask something to see the evidence trail</p>
                <p className="mt-2 max-w-sm text-xs leading-5 text-[var(--muted)]">
                  ContextCore retrieves the closest embedded chunks (with timestamps for audio/video) beside every answer.
                </p>
              </div>
            )}
          </div>

          <div className="panel overflow-hidden">
            <div className="flex items-center justify-between border-b border-[var(--line)] p-5 sm:p-6">
              <div>
                <p className="eyebrow">Recent questions</p>
                <h3 className="mt-1 text-lg font-semibold tracking-[-0.025em]">Query stream</h3>
              </div>
              <a href="/admin" className="text-xs font-semibold text-[var(--cyan-ink)] hover:underline">
                View telemetry
              </a>
            </div>
            <div className="divide-y divide-[var(--line)]">
              {overview.isLoading ? (
                [1, 2, 3].map(item => (
                  <div key={item} className="p-5">
                    <div className="skeleton h-3 w-4/5" />
                    <div className="mt-3 skeleton h-3 w-1/3" />
                  </div>
                ))
              ) : data?.queries.length ? (
                data.queries.slice(0, 4).map(item => (
                  <button
                    key={item.id}
                    className="query-row w-full text-left"
                    onClick={() => {
                      setQuestion(item.question);
                      queryInputRef.current?.focus();
                    }}
                  >
                    <span className="query-row-icon">
                      <MessageSquare size={14} />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-xs font-medium text-[var(--ink)]">
                        {item.question}
                      </span>
                      <span className="mt-1 block text-[10px] text-[var(--muted)]">
                        {item.createdAt} · {item.latency.toFixed(2)}s
                      </span>
                    </span>
                    <Check size={14} className="text-[var(--cyan-ink)]" />
                  </button>
                ))
              ) : (
                <div className="p-6 text-center text-xs text-[var(--muted)]">
                  No questions logged yet.
                </div>
              )}
            </div>
          </div>
        </section>
      </div>
    </AppShell>
  );
}
