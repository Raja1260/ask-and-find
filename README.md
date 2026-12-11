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
  proprietary model. Chat and embeddings are selected independently
  (`LLM_PROVIDER` / `EMBED_PROVIDER`), so each can swap to a different hosted *open-weight*
  model API when self-hosting isn't available or affordable.
- **Deployment:** Docker Compose + Caddy (self-hosted VPS, everything on one box, fully
  self-hosted) or Vercel + Render + Neon + Groq + Cohere (managed, no server to administer,
  $0 cost) — see "Deploying to a live URL" below.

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

**Managed platforms, no server to administer, $0 cost** (Vercel + Render + Neon + Groq + Cohere):

- **Web** → Vercel (`apps/web`, set `NEXT_PUBLIC_API_URL` to the Render API URL)
- **API** → Render web service, Free plan (`apps/api`, `npm run build` / `npm start`) — a
  persistent Node process, not serverless, which is required: ingestion runs on an in-process
  background queue (see "Decisions" below) that assumes a long-running server. This is also
  why the API can't move to Vercel — Vercel only runs stateless serverless functions, which
  would drop in-progress ingestion and uploaded files on the floor between invocations.
- **Database** → Neon (Postgres with `pgvector` support, free tier)
- **Chat** → Groq (`LLM_PROVIDER=openai_compatible`, free tier, no card) — Ollama can't run a
  3-4GB chat model on a small managed instance, so this swaps self-hosted Ollama for a
  *hosted* open-weight model instead (Llama 3.3, not a closed API like GPT/Claude/Gemini).
- **Embeddings** → Cohere (`EMBED_PROVIDER=cohere`), free trial key, no card required — Groq
  has no embeddings API at all. Self-hosting the embedding model instead (a second Render
  service running Ollama) was tried and reverted: Render only offers private services on a
  paid plan, which failed the $0 constraint. Together AI's embeddings API was also considered
  and reverted for the same reason (requires a card). `output_dimension` is set to match the
  existing `vector(768)` column, so no schema migration was needed to switch providers.

See `apps/api/.env.example` for the full variable list and `render.yaml` for the Blueprint —
only secrets (`DATABASE_URL`, `JWT_SECRET`, `OPENAI_COMPATIBLE_API_KEY`, `COHERE_API_KEY`,
`WEB_ORIGIN`) need to be entered by hand.

This path trades "fully self-hosted" for "nothing to administer, nothing to pay for" — both
the chat and embedding models are still open-weight, just hosted by someone else for free
rather than run on infrastructure we administer ourselves.

Caddy automatically provisions TLS certificates for `DOMAIN` and `API_DOMAIN` via Let's
Encrypt. Point both DNS records at the VPS first.

## How it works

1. **Upload** — a file is stored on disk and a `document_versions` row is created with
   status `pending`. The upload request returns immediately; parsing happens in the
   background (an in-process queue, see "Decisions" below).
2. **Parse** — PDFs are parsed with `pdfjs-dist` at the text-position level: paragraphs and
   tables are told apart by horizontal gaps between text runs, and table rows that wrap
   across multiple physical lines are re-merged using the actual vertical gap between lines
   (wrapped lines sit much closer together than genuinely different rows — measured
   directly, not guessed). Table rows are linearized as `Column 1: value; Column 2: value`
   (not Markdown) — this reads better for a small embedding model and keeps each row
   self-contained with no dependency on a header being extracted correctly, since PDF table
   headers that wrap across lines can't always be reliably captured (see `CLAUDE.md`).
   `.docx` tables come through `mammoth` as real HTML `<table>` elements; if the table uses
   real `<th>` header cells, those become the labels instead of generic column numbers,
   since that structure is reliable in a way a PDF's wrapped physical lines are not.
   `.txt` is split on blank lines.
3. **Chunk** — paragraphs are grouped into ~1200-character chunks with overlap; tables are
   kept as atomic chunks, or split by row if huge (each row line is already self-contained,
   so nothing needs to be repeated across the split).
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
- **Ollama (open-weight models), self-hosted by default.** Chosen for local dev/self-hosted
  deployment being fully open source with no API key. Trade-off: a 3B model is noticeably
  weaker than a frontier hosted model on harder multi-hop or compound questions — verified
  directly (see "Biggest risks" below), not just assumed. Mitigated by keeping the system
  prompt strict about only answering from retrieved context (small models are more reliable
  at "stay grounded" than at "reason well"). For managed deployments, `LLM_PROVIDER` and
  `EMBED_PROVIDER` independently swap chat and embeddings to separate hosted *open-weight*
  model APIs (Groq, Cohere) — neither self-hosted Ollama option (chat or embeddings) is
  practical on a $0 managed plan: chat needs a GPU/enough RAM for a 1.9GB+ model, and
  self-hosting even the small embedding model would need a paid Render private service — see
  "Deploying to a live URL".
- **Heuristic PDF table detection instead of a layout-ML model or a hosted parsing API.**
  Keeps the whole stack open source and dependency-light. Handles tables whose rows wrap
  across multiple physical lines (common in real documents — verified against a real PDF,
  not just a clean synthetic test) by measuring actual line-to-line gaps rather than
  assuming one line is one row. Still a heuristic, not a layout model: it will misfire on
  merged cells, rotated text, or tables with no clear spatial gaps between columns.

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

1. **Table-extraction heuristic is not bulletproof.** It correctly handles rows that wrap
   across multiple physical lines (verified against a real multi-page PDF with wrapped
   headers and wrapped cells, where an earlier version of this code briefly produced a
   genuinely wrong answer by splicing two rows together — see `CLAUDE.md`). It will still
   misfire on merged cells, rotated text, or layouts with no clear spatial gap between
   columns, degrading answer quality on that specific content (the rest of the document is
   unaffected).
2. **Small LLM ceiling on compound/multi-hop questions.** Single-fact lookups and direct
   table extraction come through reliably in testing. Questions requiring combining two
   separate rules (e.g. "how much can they claim for X, and what approval step applies to
   Y") sometimes still get an incomplete or refused answer with the default 3B model — this
   is a genuine model-capability ceiling, not something further prompting fully resolves.
   Swapping to a larger model (self-hosted or hosted) trades resource cost/latency for
   better multi-hop reasoning.
3. **Single-instance ingestion queue.** An API process crash mid-ingestion leaves a version
   stuck in `processing`; the user would need to re-upload. No automatic retry/resume yet.
4. **No virus/malware scanning on uploads.** Uploaded files are parsed directly; a
   maliciously crafted PDF could in principle attempt to exploit a parser vulnerability.
   Mitigated by using well-maintained open-source parsers, but not eliminated.
5. **No automated post-generation fact-checking.** The system prompt instructs the model to
   only answer from retrieved context, but nothing independently verifies that a generated
   answer is actually supported by it before showing it to the user — the strict prompt is
   the only defense against hallucination. A dedicated groundedness-checking model (e.g.
   Bespoke-MiniCheck) as a second pass was considered but not implemented in this version.
