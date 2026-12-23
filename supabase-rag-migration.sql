-- Run this once in your Supabase SQL Editor if you want native pgvector storage
-- and VIDEO source support in public.documents.

create extension if not exists vector;

-- Add embedding vector column matching GEMINI_EMBEDDING_DIMENSIONS (default 768)
alter table public.document_chunks
  add column if not exists embedding vector(768);

create index if not exists document_chunks_embedding_idx
  on public.document_chunks
  using ivfflat (embedding vector_cosine_ops)
  with (lists = 100);

-- Optional: if public.documents has a check constraint restricting `kind`, allow VIDEO
-- (Uncomment and adjust constraint name if needed)
-- alter table public.documents drop constraint if exists documents_kind_check;
-- alter table public.documents add constraint documents_kind_check
--   check (kind in ('PDF', 'DOCX', 'MD', 'CSV', 'JSON', 'URL', 'TXT', 'AUDIO', 'VIDEO'));

-- Create private/public storage bucket `contextcore-files` for uploaded media
insert into storage.buckets (id, name, public)
values ('contextcore-files', 'contextcore-files', false)
on conflict (id) do nothing;
