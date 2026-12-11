# Ask&Find

Chat with your own documents. Upload PDFs, Word docs, or text files; ask questions in plain
English; get answers grounded in your documents with citations back to the source page.

Built with retrieval-augmented generation (RAG), fully open source and self-hostable — no
proprietary LLM API required.

## Stack

- **Frontend:** Next.js (App Router) + Tailwind — `apps/web`
- **Backend:** Express + TypeScript — `apps/api`
- **Database:** PostgreSQL + `pgvector` (storage + vector search in one place)
- **LLM + embeddings:** [Ollama](https://ollama.com), running open-weight models
  (`qwen2.5:3b` for chat, `nomic-embed-text` for embeddings) — fully local, no API key, no
  proprietary model. Swappable for a hosted *open-weight* model API (Groq/Together/OpenRouter)
  via `LLM_PROVIDER=openai_compatible`.
- **Deployment:** Docker Compose + Caddy (self-hosted VPS) or Vercel + Render + Neon + Groq
  (managed, no server to administer) — see "Deploying to a live URL" below.

## Running it

### Option A — Docker Compose (one command)

Requires Docker + Docker Compose.

```bash
cp .env.example .env            # edit JWT_SECRET at minimum
docker compose up --build
```

First boot pulls the Ollama models (~2.2GB total) inside the `ollama` container, so the first
`up` takes a few minutes. Then:

- Web: http://localhost:3000
- API: http://localhost:4000

### Option B — Native local dev (no Docker)

Requires Node 20+, a local Postgres with the `pgvector` extension, and
[Ollama](https://ollama.com) installed.

```bash
# 1. Install dependencies
npm install

# 2. Start Postgres (pgvector) and create the database — see your platform's instructions.
#    On macOS without Homebrew bottles available, Postgres.app (https://postgresapp.com)
#    bundles pgvector already and avoids a slow from-source brew build.

# 3. Pull the models once
ollama pull qwen2.5:3b
ollama pull nomic-embed-text

# 4. Configure env
cp apps/api/.env.example apps/api/.env   # set DATABASE_URL, JWT_SECRET
cp apps/web/.env.example apps/web/.env.local  # NEXT_PUBLIC_API_URL=http://localhost:4000

# 5. Run migrations
npm run db:migrate

# 6. Start everything
npm run dev
```

### Deploying to a live URL

Two paths, depending on whether you want to manage a server:

**Self-hosted VPS** (keeps Ollama, fully self-hosted end to end):

```bash
cp .env.example .env   # set DOMAIN, API_DOMAIN, JWT_SECRET, POSTGRES_PASSWORD
docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d --build
```

**Managed platforms, no server to administer** (Vercel + Render + Neon + Groq):

- **Web** → Vercel (`apps/web`, set `NEXT_PUBLIC_API_URL` to the Render API URL)
- **API** → Render web service (`apps/api`, `npm run build` / `npm start`)
- **Database** → Neon (Postgres with `pgvector` support, free tier)
- **LLM** → Groq (`LLM_PROVIDER=openai_compatible`, `OPENAI_COMPATIBLE_BASE_URL=https://api.groq.com/openai/v1`) — Ollama can't run on serverless/managed Node hosting (no persistent multi-GB model process), so this swaps self-hosted Ollama for a *hosted* open-weight model instead. Groq has no embeddings API, so embeddings go to Together AI (`OPENAI_COMPATIBLE_EMBED_BASE_URL=https://api.together.xyz/v1`, model `BAAI/bge-base-en-v1.5` — 768-dim, matches the existing schema). See `apps/api/.env.example` for the full variable list.

This path trades "fully self-hosted" for "nothing to administer" — still an open-weight model
(not a closed API like GPT/Claude/Gemini), just hosted inference instead of a self-run server.

Caddy automatically provisions TLS certificates for `DOMAIN` and `API_DOMAIN` via Let's
Encrypt. Point both DNS records at the VPS first.

## How it works

1. **Upload** — a file is stored on disk and a `document_versions` row is created with
   status `pending`. The upload request returns immediately; parsing happens in the
   background (an in-process queue, see "Decisions" below).
2. **Parse** — PDFs are parsed with `pdfjs-dist` at the text-position level, so paragraphs
   and tables can be told apart by looking at horizontal gaps between text runs (tables
   are rendered to Markdown so the LLM can read them as structured data, not scrambled
   text). `.docx` tables come through `mammoth` as real HTML `<table>` elements, which are
   converted to Markdown directly. `.txt` is split on blank lines.
3. **Chunk** — paragraphs are grouped into ~1200-character chunks with overlap; tables are
   kept as atomic chunks (or split by row with the header repeated, if huge) so a table
   never gets silently sliced in half.
4. **Embed** — each chunk is embedded with `nomic-embed-text` via Ollama and stored in
   Postgres as a `vector(768)` column, indexed with `pgvector`'s HNSW index.
5. **Chat** — a question is embedded, the closest chunks are retrieved (filtered to the
   asking user and to the *active version* of each document — see versioning below), and
   the model is instructed to answer only from those excerpts, citing them by number. If
   nothing clears a similarity threshold (0.55, empirically calibrated — see `CLAUDE.md`
   for how an initial 0.3 threshold let unrelated questions through), it refuses instead of
   guessing, and the refusal wording is itself checked so a refusal never carries citations.
6. **Citations** — every assistant message stores which document + page each part of the
   answer came from, shown under the message in the chat UI.

### Versioning

Each upload is a *version* of a logical document. Re-uploading the same document creates a
new version; the newest ready version becomes "active" automatically, and only the active
version is ever searched during chat — so an answer never silently comes from a stale
upload. Past versions aren't deleted automatically; you can browse them, switch which one is
active, or delete a specific version (or the whole document) permanently from the document's
detail page.

### Deletion

Deleting a version or document removes the database rows (which cascade to their chunks)
*and* the file on disk. Nothing is soft-deleted or left queryable.

## Decisions and trade-offs

- **In-process ingestion queue instead of BullMQ/Redis.** Background processing (parse →
  chunk → embed) still happens off the request thread, but via a small in-memory queue
  inside the API process rather than a separate worker + Redis. This removes a whole
  service/dependency for a single-instance deployment. Trade-off: it doesn't survive an API
  process restart mid-job (an in-flight ingestion would need to be re-triggered by
  re-uploading), and it wouldn't scale past one API instance without reintroducing a real
  queue. For this app's scale, that's the right trade.
- **pgvector instead of a dedicated vector database.** One fewer moving part to deploy and
  secure, and per-user filtering is a plain SQL `WHERE user_id = ...` instead of a separate
  metadata-filtering API.
- **Ollama (open-weight models) instead of a hosted provider.** Chosen for being fully open
  source and self-hostable. Trade-off: a 3B model is noticeably weaker than a frontier hosted
  model, especially on harder multi-hop questions — mitigated by keeping the system prompt
  strict about only answering from retrieved context (small models are more reliable at "stay
  grounded" than at "reason well").
- **Heuristic PDF table detection instead of a layout-ML model or a hosted parsing API.**
  Keeps the whole stack open source and dependency-light. It works well for clearly
  columnar tables but will misfire on merged cells, rotated text, or multi-line cells.

## What was chosen not to build, and why

- **Real-time collaboration / sharing documents between users.** Out of scope — the brief's
  user quotes are all about *privacy* ("nobody else should see them"), not sharing.
- **OCR for scanned/image-only PDFs.** `pdfjs-dist` only extracts real text layers; a
  scanned PDF with no text layer will ingest as empty and fail loudly rather than silently
  producing a blank, useless document. Adding OCR (e.g. Tesseract) is a reasonable next step
  but adds real build/runtime weight for a 48-hour scope.
- **Fine-grained chunk-level citation highlighting in the source PDF.** Citations point to a
  document + page number, not a pixel-precise bounding box. A full PDF viewer with
  highlighted spans is a meaningfully bigger frontend investment than the deadline allows.
- **Horizontal scaling / multi-instance deployment.** The in-process queue and single
  Postgres instance assume one API process. Documented above as a conscious trade-off.

## Biggest risks

1. **Table-extraction heuristic is not bulletproof.** Complex or unusually formatted tables
   may parse as garbled text rather than a clean Markdown table, degrading answer quality on
   that content specifically (the rest of the document is unaffected).
2. **Small local LLM ceiling.** `qwen2.5:3b` is fast and cheap to self-host but will
   sometimes misread context or answer imprecisely on genuinely hard questions, compared to
   a frontier hosted model. The system prompt is tuned to make it say "I don't know" rather
   than hallucinate, but it's not perfect.
3. **Single-instance ingestion queue.** An API process crash mid-ingestion leaves a version
   stuck in `processing`; the user would need to re-upload. No automatic retry/resume yet.
4. **No virus/malware scanning on uploads.** Uploaded files are parsed directly; a
   maliciously crafted PDF could in principle attempt to exploit a parser vulnerability.
   Mitigated by using well-maintained open-source parsers, but not eliminated.
