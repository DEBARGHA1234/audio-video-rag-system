-- Complete Supabase Postgres schema for ContextCore RAG Workspace
-- Paste and run this entire script in the Supabase SQL Editor.

create extension if not exists vector;
create extension if not exists pgcrypto;

-- 1. Workspaces
create table if not exists public.workspaces (
  id uuid primary key default gen_random_uuid(),
  name text not null default 'Default Workspace',
  created_at timestamptz not null default now()
);

-- Seed default workspace expected by server/supabase.ts (CONTEXTCORE_WORKSPACE_ID)
insert into public.workspaces (id, name)
values ('00000000-0000-0000-0000-000000000001', 'ContextCore Workspace')
on conflict (id) do nothing;

-- 2. Documents
create table if not exists public.documents (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  name text not null,
  kind text not null check (kind in ('PDF', 'DOCX', 'MD', 'CSV', 'JSON', 'URL', 'TXT', 'AUDIO', 'VIDEO')),
  source_uri text not null,
  content_hash text,
  raw_size_bytes bigint,
  display_size text not null default 'Text source',
  status text not null default 'indexed' check (status in ('indexed', 'processing', 'failed')),
  summary text not null default '',
  cleaned_content text not null default '',
  tags text[] not null default '{}',
  chunk_count integer not null default 0,
  uploaded_by_manus_user_id text,
  is_demo boolean not null default false,
  uploaded_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);

create index if not exists documents_workspace_uploaded_idx
  on public.documents (workspace_id, uploaded_at desc);

-- 3. Document chunks (with pgvector embedding matching GEMINI_EMBEDDING_DIMENSIONS=768)
create table if not exists public.document_chunks (
  id uuid primary key default gen_random_uuid(),
  document_id uuid not null references public.documents(id) on delete cascade,
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  chunk_index integer not null,
  content text not null,
  content_hash text,
  metadata jsonb not null default '{}'::jsonb,
  embedding vector(768),
  is_demo boolean not null default false,
  created_at timestamptz not null default now()
);

create index if not exists document_chunks_workspace_idx
  on public.document_chunks (workspace_id, document_id, chunk_index);

create index if not exists document_chunks_embedding_idx
  on public.document_chunks
  using ivfflat (embedding vector_cosine_ops)
  with (lists = 100);

-- 4. Queries
create table if not exists public.queries (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  question text not null,
  normalized_question text not null,
  answer text not null default '',
  status text not null default 'answered' check (status in ('answered', 'failed')),
  error_message text,
  latency_ms integer,
  retrieval_latency_ms integer,
  total_tokens integer,
  cache_hit boolean not null default false,
  model text,
  created_at timestamptz not null default now()
);

create index if not exists queries_workspace_created_idx
  on public.queries (workspace_id, created_at desc);

-- 5. Query citations
create table if not exists public.query_citations (
  id uuid primary key default gen_random_uuid(),
  query_id uuid not null references public.queries(id) on delete cascade,
  document_id uuid not null references public.documents(id) on delete cascade,
  rank integer not null,
  score double precision not null default 0,
  excerpt text not null default '',
  is_demo boolean not null default false,
  created_at timestamptz not null default now()
);

create index if not exists query_citations_query_rank_idx
  on public.query_citations (query_id, rank asc);

-- 6. Answer cache
create table if not exists public.answer_cache (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  corpus_version integer not null default 1,
  normalized_question text not null,
  answer text not null,
  citations jsonb not null default '[]'::jsonb,
  latency_ms integer,
  total_tokens integer,
  expires_at timestamptz,
  is_demo boolean not null default false,
  created_at timestamptz not null default now(),
  unique (workspace_id, corpus_version, normalized_question)
);

-- 7. Activity events
create table if not exists public.activity_events (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  event_type text not null,
  label text not null,
  detail text not null default '',
  tone text not null default 'info' check (tone in ('good', 'info', 'warn')),
  is_demo boolean not null default false,
  created_at timestamptz not null default now()
);

create index if not exists activity_events_workspace_created_idx
  on public.activity_events (workspace_id, created_at desc);

-- 8. Daily usage telemetry
create table if not exists public.usage_daily (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  day date not null,
  users_count integer not null default 0,
  documents_count integer not null default 0,
  queries_count integer not null default 0,
  daily_active_users integer not null default 0,
  indexed_chunks integer not null default 0,
  request_count integer not null default 0,
  cached_request_count integer not null default 0,
  failed_request_count integer not null default 0,
  input_tokens integer not null default 0,
  output_tokens integer not null default 0,
  estimated_cost_usd numeric(12,6) not null default 0,
  avg_latency_ms integer,
  p95_latency_ms integer,
  created_at timestamptz not null default now(),
  unique (workspace_id, day)
);

create index if not exists usage_daily_workspace_day_idx
  on public.usage_daily (workspace_id, day desc);

-- 9. Evaluation cases
create table if not exists public.evaluation_cases (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  question text not null,
  active boolean not null default true,
  is_demo boolean not null default false,
  created_at timestamptz not null default now()
);

-- 10. Evaluation runs
create table if not exists public.evaluation_runs (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  status text not null default 'completed',
  case_count integer not null default 0,
  context_precision numeric(8,6) not null default 0,
  faithfulness numeric(8,6) not null default 0,
  answer_relevancy numeric(8,6) not null default 0,
  retrieval_p95_ms integer not null default 0,
  cost_per_request_usd numeric(12,6) not null default 0,
  started_at timestamptz not null default now(),
  completed_at timestamptz,
  is_demo boolean not null default false,
  created_at timestamptz not null default now()
);

create index if not exists evaluation_runs_workspace_created_idx
  on public.evaluation_runs (workspace_id, created_at desc);

-- 11. Evaluation results
create table if not exists public.evaluation_results (
  id uuid primary key default gen_random_uuid(),
  run_id uuid not null references public.evaluation_runs(id) on delete cascade,
  case_id uuid not null references public.evaluation_cases(id) on delete cascade,
  context_precision numeric(8,6) not null default 0,
  faithfulness numeric(8,6) not null default 0,
  answer_relevancy numeric(8,6) not null default 0,
  retrieval_latency_ms integer not null default 0,
  status text not null default 'review',
  created_at timestamptz not null default now()
);

-- 12. Daily evaluation trend
create table if not exists public.evaluation_daily (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  day date not null,
  context_precision numeric(8,6) not null,
  faithfulness numeric(8,6) not null,
  answer_relevancy numeric(8,6) not null,
  is_demo boolean not null default false,
  created_at timestamptz not null default now(),
  unique (workspace_id, day)
);

create index if not exists evaluation_daily_workspace_day_idx
  on public.evaluation_daily (workspace_id, day desc);

-- 13. Workspace settings
create table if not exists public.workspace_settings (
  workspace_id uuid primary key references public.workspaces(id) on delete cascade,
  top_k integer not null default 5,
  answer_cache_enabled boolean not null default true,
  evaluation_telemetry_enabled boolean not null default true,
  notifications_enabled boolean not null default true,
  theme text not null default 'light',
  is_demo boolean not null default false,
  updated_at timestamptz not null default now()
);

-- Seed default settings row (required by getSettings().single())
insert into public.workspace_settings (workspace_id, top_k, answer_cache_enabled, evaluation_telemetry_enabled, notifications_enabled, theme)
values ('00000000-0000-0000-0000-000000000001', 5, true, true, true, 'light')
on conflict (workspace_id) do nothing;

-- Enable Row Level Security (the backend uses SUPABASE_SERVICE_ROLE_KEY, which bypasses RLS)
alter table public.workspaces enable row level security;
alter table public.documents enable row level security;
alter table public.document_chunks enable row level security;
alter table public.queries enable row level security;
alter table public.query_citations enable row level security;
alter table public.answer_cache enable row level security;
alter table public.activity_events enable row level security;
alter table public.usage_daily enable row level security;
alter table public.evaluation_cases enable row level security;
alter table public.evaluation_runs enable row level security;
alter table public.evaluation_results enable row level security;
alter table public.evaluation_daily enable row level security;
alter table public.workspace_settings enable row level security;

-- Storage bucket used by server/storage.ts
insert into storage.buckets (id, name, public)
values ('contextcore-files', 'contextcore-files', false)
on conflict (id) do nothing;
