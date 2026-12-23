# ContextCore — Audio, Video & Document RAG System

A standalone full-stack **Retrieval-Augmented Generation (RAG)** workspace built with **React, TypeScript, Express, tRPC, Supabase (Postgres + `pgvector`), Drizzle ORM, and Google Gemini**.

Upload audio recordings, video files, YouTube links, PDFs, DOCX files, web pages, or plain text notes — ContextCore transcribes or extracts the real content, splits it into overlapping timestamped chunks, generates vector embeddings with Gemini, and answers questions strictly from your indexed evidence with inline source citations.

---

## Screenshots

### Workspace — Multimodal Ingestion & Grounded Q&A
![ContextCore Workspace](docs/screenshots/workspace.png)

### Document Library
![Indexed Document Library](docs/screenshots/documents.png)

### RAG Evaluation (LLM-as-Judge)
![RAG Evaluation Dashboard](docs/screenshots/evaluations.png)

### Admin Telemetry & Live Service Checks
![Admin Telemetry Dashboard](docs/screenshots/admin.png)

### Workspace Settings & Runtime Status
![Workspace Settings](docs/screenshots/settings.png)

---

## Key Features

- **Real Audio & Video Transcription**
  - Streams uploaded audio (`MP3`, `WAV`, `M4A`, `AAC`, `OGG`, `FLAC`, `OPUS`) and video (`MP4`, `MOV`, `MKV`, `AVI`, `WebM`) up to `200 MB` via `POST /api/upload`.
  - Extracts audio from video locally with `ffmpeg` when installed, or uploads video directly to the **Gemini Files API** for verbatim, timestamped transcription.
- **YouTube & Web URL Ingestion**
  - Automatically detects YouTube URLs (`youtube.com/watch`, `youtu.be`, `shorts`, `embed`, `live`) and pulls real timestamped captions, falling back to `yt-dlp` + Gemini audio transcription if captions are unavailable.
  - Fetches and cleans standard web articles (`http`/`https`) with SSRF protection.
- **PDF, DOCX & Structured Text Parsing**
  - Extracts PDF text via Gemini multimodal document understanding and parses `.docx` XML directly in Node.js (`zlib`), alongside `MD`, `CSV`, `JSON`, and `TXT`.
- **Vector Embeddings & Grounded Retrieval**
  - Generates 768-dimensional embeddings via `gemini-embedding-001` (with `gemini-embedding-2` fallback) and stores them in Supabase `document_chunks` (`pgvector` + JSONB metadata).
  - Performs cosine similarity retrieval respecting your persisted `top_k` setting and returns answers grounded strictly in the retrieved chunks with timestamps and similarity scores.
- **Resilient Against API Spikes**
  - Exponential backoff + random jitter + per-request timeouts on HTTP `503 UNAVAILABLE` / `429` responses, plus optional `GEMINI_FALLBACK_MODEL` support.
  - Corpus-versioned answer caching in Supabase that automatically invalidates when documents are added, deleted, or `top_k` changes.
- **Session Scoping (New Chat / Reset Context)**
  - **Soft Reset:** Isolates a fresh chat session so queries only search newly added sources without deleting existing documents.
  - **Hard Reset:** Clears workspace documents, chunks/embeddings, cached answers, and query history from Supabase.
- **Live Indexing Estimator & Progress**
  - Estimates expected chunking/transcription duration before indexing starts and displays a live elapsed/remaining countdown while processing.
- **Built-in RAG Evaluation & Telemetry**
  - Runs throttled LLM-as-judge evaluations measuring **Context Precision**, **Faithfulness**, **Answer Relevancy**, retrieval P95 latency, and token cost.

---

## Use Cases

1. **Meeting & Lecture Intelligence** — Drop recorded Zoom/Meet calls or voice memos (`MP4`, `M4A`, `MP3`) and ask *"What did the team decide about the Q3 launch?"* with exact `[MM:SS–MM:SS]` timestamp citations.
2. **YouTube Video Research** — Paste a YouTube URL to index the full transcript and query specific topics without scrubbing through hour-long videos.
3. **Document & Policy Q&A** — Index product specs, contracts, or research papers (`PDF`, `DOCX`, `Markdown`) and verify every answer against the retrieved excerpt.
4. **Isolated Research Sessions** — Use **New Chat (Soft Reset)** to scope Q&A to a single new project or upload batch while keeping your main library intact.

---

## Tech Stack

- **Frontend:** React 19, Vite, Tailwind CSS v4, Radix UI, Recharts, wouter, tRPC + React Query
- **Backend:** Node.js, Express, tRPC v11, Zod, `jose` (JWT)
- **AI & Embeddings:** Google Gemini REST & Files API (`gemini-3.5-flash-lite`, `gemini-embedding-001`)
- **Vector & App Data:** Supabase (Postgres + `pgvector` + Storage)
- **User / Auth Schema:** Drizzle ORM + MySQL / TiDB Cloud (`DISABLE_AUTH=true` local dev bypass or Supabase Auth)

---

## Quick Start

### 1. Install Dependencies

```powershell
pnpm install
```

### 2. Configure Environment

Copy `.env.example` to `.env` at the repository root and fill in your credentials:

```env
DATABASE_URL=mysql://user:password@localhost:3306/contextcore
SUPABASE_URL=https://your-project.supabase.co
SUPABASE_SERVICE_ROLE_KEY=your-supabase-service-role-key
JWT_SECRET=replace-with-a-long-random-secret
GEMINI_API_KEY=your-gemini-api-key
# Optional: fallback model if primary hits 503 UNAVAILABLE
# GEMINI_FALLBACK_MODEL=
PORT=3000
NODE_ENV=development
DISABLE_AUTH=true
```

### 3. Set Up Databases

1. **Supabase:** Open the **Supabase SQL Editor** and run [`supabase-schema.sql`](supabase-schema.sql) to create all 13 `public.*` tables, `pgvector` indexes, default workspace seed row, and the `contextcore-files` storage bucket.
2. **MySQL / TiDB (Drizzle user table):**
   ```powershell
   pnpm.cmd drizzle-kit push
   ```

### 4. Optional Media Tools

For faster local video audio extraction and captionless YouTube audio fallback:

```powershell
winget install Gyan.FFmpeg yt-dlp.yt-dlp
```

### 5. Run Locally

```powershell
pnpm.cmd dev
```

Open **http://localhost:3000** in your browser.

---

## Scripts & API Endpoints

| Command | Description |
| --- | --- |
| `pnpm.cmd dev` | Start Express + Vite dev server on `PORT` (default `3000`) |
| `pnpm.cmd build` | Build frontend (`dist/public`) and server bundle (`dist/index.js`) |
| `pnpm.cmd start` | Run the production server (`node dist/index.js`) |
| `pnpm.cmd check` | Run TypeScript type check (`tsc --noEmit`) |
| `pnpm.cmd test` | Run Vitest unit tests |

- `GET /api/health` — Live status of Gemini API key, Supabase, MySQL/TiDB, `ffmpeg`, and auth mode
- `POST /api/upload?name=...&mimeType=...&sessionId=...` — Raw binary streaming upload for audio, video, PDF, DOCX, and text files
- `/api/trpc/*` — tRPC procedures (`workspace.overview`, `workspace.ingest`, `workspace.ask`, `workspace.documents`, `workspace.evaluations`, `workspace.runEvaluation`, `workspace.admin`, `workspace.settings`, `workspace.resetWorkspace`)
