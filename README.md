# ContextCore RAG Workspace

Standalone React / Express / tRPC / Drizzle / Supabase RAG workspace.

## Scripts

- `pnpm dev`: start the development server (honors `PORT`, default `3000`).
- `pnpm build` / `pnpm start`: build and serve `dist/index.js` and `dist/public/`.
- `pnpm db:migrate`: apply checked-in Drizzle migrations.
- `pnpm db:push`: generate and apply new schema changes.
- `pnpm check`: run TypeScript type checking.
- `pnpm test`: run Vitest unit tests.

## Environment

Copy `.env.example` to `.env` and fill in your values:

- `DATABASE_URL`
- `SUPABASE_URL`
- `SUPABASE_SERVICE_ROLE_KEY`
- `JWT_SECRET`
- `GEMINI_API_KEY`
- `PORT`
- `NODE_ENV`
- `DISABLE_AUTH` (`true` to bypass login during local development)
