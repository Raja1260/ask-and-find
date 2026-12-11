# CLAUDE.md

Guidance for AI coding assistants (Claude Code, Cursor, etc.) working in this repo.

## What this is

Ask&Find — a RAG "chat with your documents" app. TypeScript monorepo: Next.js + Tailwind
frontend (`apps/web`), Express backend (`apps/api`), shared types (`packages/shared`).
Everything is open source: Postgres+pgvector for storage/vector search, open-weight models
for LLM + embeddings (no proprietary API calls). Two deployment paths: self-hosted VPS via
Docker Compose + Caddy (Ollama runs locally, serving both chat and embeddings — fully
self-hosted, no third party in the inference path at all), or managed platforms — Vercel
(web) + Render (API) + Neon (Postgres) + Groq (chat) + Cohere (embeddings). The managed path
optimizes for $0 cost, not self-hosted purity: both chat and embeddings go to a hosted
provider there because self-hosting either on Render would require a paid plan (chat needs
more RAM than a free instance has; embeddings would need a paid private service). Both
providers still serve/are open-weight-adjacent in spirit (Groq serves Llama, an open-weight
model) or are at least free-tier-with-no-card (Cohere's trial key) — the hosting companies
themselves are ordinary closed-source SaaS, same as any cloud provider. `LLM_PROVIDER` and
`EMBED_PROVIDER` are independent env vars so each can point at a different backend — see
`services/llmProvider.ts`. See the README's "Deploying to a live URL" for exact env vars.

## Hard constraints (do not relax these without being asked)

- **Per-user data isolation.** Every query against `chunks`, `documents`, `document_versions`,
  `conversations` must filter by the authenticated `user_id`. Never trust a client-supplied
  user id — always derive it from the verified JWT (`req.userId` set by `requireAuth`).
- **True delete.** Deleting a document or document version must remove the DB rows *and* the
  file on disk. Never implement delete as a soft/hidden flag.
- **Grounded answers only.** The chat system prompt must forbid outside knowledge and require
  the model to say it doesn't know rather than guess. Don't weaken this instruction.
- **Open source only.** No calls to proprietary LLM APIs (OpenAI, Anthropic, Gemini, etc.) in
  the default path. The `LLM_PROVIDER=openai_compatible` escape hatch is for *open-weight*
  models served over an OpenAI-compatible API (Groq, Together, OpenRouter) — not for closed
  models.

## Conventions

- No comments explaining *what* code does — only non-obvious *why*.
- Don't add abstractions, config flags, or error handling for cases that can't occur.
- Migrations are plain numbered `.sql` files in `apps/api/src/db/migrations/`, applied by the
  custom runner in `db/migrate.ts` (no migration framework dependency).
- The ingestion queue (`apps/api/src/jobs/queue.ts`) is intentionally an in-process queue, not
  BullMQ/Redis — this was a deliberate simplification (see "Where AI was wrong" below), not an
  oversight. Don't reintroduce Redis without discussing it first.

## Where the AI was wrong (and how it was caught)

**The grounding safety check was wrong, and it's the kind of wrong that matters most for this
product.** The original implementation filtered retrieved chunks by cosine similarity >= 0.3
before answering, and told the model "never use outside knowledge" in the system prompt. It
looked reasonable and matched common RAG-tutorial advice. It was wrong in two compounding
ways, both only found by actually asking the running system adversarial questions instead of
just the happy-path one:

1. **The threshold was far too low.** Testing with `nomic-embed-text`, asking "What is the
   capital of France?" against a completely unrelated HR policy document scored 0.41
   similarity — well above the 0.3 cutoff. Unrelated short-text pairs have a similarity
   "floor" well above zero for this embedding model; 0.3 didn't even clear that floor, so
   almost every query passed the relevance gate regardless of actual relevance.
2. **The soft instruction wasn't enough.** With irrelevant context passed through, `qwen2.5:3b`
   answered "The capital of France is Paris" from its own training data anyway — the one-line
   "never use outside knowledge" instruction didn't reliably override a small model's instinct
   to just answer a question it knows the answer to.

This was caught by deliberately asking the deployed system an off-topic question and reading
the actual response, not by reasoning about the prompt in the abstract. Fix: (a) recalibrated
the threshold to 0.55 by empirically measuring similarity scores for known-relevant vs.
known-unrelated queries against real data, and (b) rewrote the system prompt as explicit
priority-ordered rules with a verbatim required refusal string. A second round of testing then
caught a *new* self-inflicted regression — an extra "reminder" sentence appended right before
the question over-anchored the small model into refusing even questions the context clearly
answered. Removing that line fixed it without reopening the original hole. Verified all three
cases afterward: relevant question → cited answer, off-topic → refusal, same-domain-but-
uncovered → refusal.

**Third round, found testing a real PDF with a table:** once table extraction was fixed (see
below), a question about a table's own data still got refused. The retrieved table chunk
scored *lower* similarity (0.52) than an unrelated chunk in the same short document (0.57) —
nomic-embed-text doesn't rank "the chunk with the actual numbers" above "a topically-adjacent
chunk" reliably for this kind of content. The bug wasn't the embedding score itself, though —
it was the code filtering *individual* chunks below the 0.55 threshold out of the context
sent to the model. That silently dropped the one chunk with the answer and left only the
irrelevant one, which is why the model correctly said "I don't have enough information" from
what it was actually given. Fix: the threshold now gates whether to attempt an answer at all
(based on the single best-matching chunk), not which of the retrieved chunks the model gets
to see — once gated open, all retrieved chunks go to the model and the system prompt's own
per-excerpt relevance judgment does the rest. See `services/chatService.ts`.

**Fourth round, found from real user testing against a dense benchmark PDF (not a document I
authored myself):** three more real bugs, all caught because a user tried adversarial
questions against an actual uploaded PDF rather than my own hand-picked test cases.

1. **Wrong answer from table row cross-contamination.** Asked "which severity level applies
   to degraded API latency," the system confidently answered "SEV-1" — wrong, the document
   says SEV-2. Root cause: the PDF's severity table had a header *and every row* wrapped
   across 2+ physical lines (e.g. "SEV-1" and "(Critical)" render as two separate lines,
   13.5pt apart measured directly from the PDF's text coordinates, vs. ~24.7pt between
   different rows — a clear, measurable gap). The parser treated every physical line as one
   full table row, so SEV-2's wrapped continuation line got spliced onto SEV-1's row. Fixed
   by finding the biggest jump in the sorted list of line-to-line y-gaps (separates
   "same-row wrap" from "different-row" gaps without a guessed constant, and degrades to
   "every line is its own row" when a table has no wrapping at all — see
   `findRowBreakThreshold` in `pdfParser.ts`). This alone fixed the row-mixing but surfaced a
   second bug: `linearizeTable` used `rows[0]` as the "header" to source labels from, and for
   this table `rows[0]` was SEV-1's own *data* row (the real header — also wrapped across 5
   physical lines — never made it into the block). That silently (a) dropped SEV-1's own
   facts from the output entirely and (b) mislabeled every other row as e.g. "SEV-1
   (Critical): SEV-2 (High)". Fixed by never trusting any extracted PDF row as a header
   source — generic `Column N:` labels are used instead, and every row is always included
   in the output. (docx tables keep real header labels, since mammoth's `<th>` structure is
   reliable in a way a PDF's wrapped physical lines are not.)
2. **Citation numbers didn't match the citation list shown in the UI.** The model would cite
   `[4]` inline, but the rendered citation list only had 2 entries. Cause: the citation list
   was deduplicated by document+page before rendering, which renumbers it, while the model
   was told "`[N]` = the Nth excerpt" using the *undeduplicated* raw list. Fixed by never
   deduplicating citations — one per chunk, same order given to the model, so the numbers
   always line up. A repeated page in the list is a cosmetic redundancy; a citation number
   that points at nothing is a trust problem, and the brief is explicit that trust/traceability
   matters more than tidiness here.
3. **Ollama silently truncating context.** Several questions needing facts from a chunk placed
   mid-context (not the top-ranked one) got answered as if that chunk didn't exist, or from a
   completely unrelated chunk. The LLM call never set `num_ctx` — Ollama defaults to a small
   runtime context window *regardless of what the model itself supports*
   (`qwen2.5:3b` supports 32768 tokens, but Ollama won't use anywhere near that unless told
   to). Verified directly: replayed the exact failing prompt against Ollama's HTTP API with
   and without `options: { num_ctx: 8192 }` — same prompt, visibly different (and correct)
   behavior with the override. Fixed in `llmProvider.ts`. This had been silently degrading
   answers on anything but the smallest test documents since the very first version of this
   file.

Lesson across all three: my own hand-crafted test cases (a 3-row pricing table, a short HR
memo) were too clean to catch any of this. Real documents have wrapped table cells and enough
chunks to actually hit context limits — "write a synthetic test and it passes" is not the same
bar as "a user's real file works."

**Secondary lesson, same session:** the project folder was renamed while a locally running
Postgres server (started against the old path) was still live, on the assumption that
renaming is always safe because Unix file descriptors are inode-based. True for files held
open continuously, false for Postgres specifically — its checkpointer reopens `pg_control`
*by path* periodically, not just at startup. It looked fine immediately (a `SELECT 1`
succeeded right away) and only PANIC'd ~10 minutes later. Caught by polling an ingestion job's
status instead of trusting the immediate "looks fine" check, then reading
`infra/pgdata/server.log`. Lesson: "works right after the change" ≠ "the change was safe" for
stateful services — don't rename a directory a live stateful process has open, full stop.

## Architecture notes for future changes

- `services/llmProvider.ts` is the only place that talks to an LLM/embedding backend. If you
  add a new provider, implement `EmbedProvider` and/or the full `LlmProvider` interface as
  needed — don't leak provider-specific request shapes into callers. `LLM_PROVIDER` (chat)
  and `EMBED_PROVIDER` (embeddings) pick their implementations independently, so e.g. chat
  and embeddings can each point at a different hosted provider (see "What this is" above).
- `services/parsers/` extracts text (and heuristically detects tables) from PDF/docx/txt.
  Table detection in PDFs (`pdfParser.ts`) is two-step: (1) learns column x-positions by
  clustering item start-x across the whole candidate table and assigns each row's items to
  the nearest learned column — deliberately *not* a per-row gap threshold, because a long
  cell value leaves less trailing whitespace than a short one in the same column, which made
  per-row thresholds merge/split inconsistently row to row; (2) merges physical lines that
  are a wrapped continuation of the same logical row by finding the biggest jump in
  line-to-line y-gaps (`findRowBreakThreshold`) — without this, a row that wraps across 2+
  lines gets split into multiple fake rows and can splice onto its neighbor (see "Where AI
  was wrong"). Still a heuristic, not a real layout model — it will misfire on merged cells,
  rotated text, or layouts with no clear spatial gap between columns. Known limitation,
  documented in the README's "risks" section.
- Table rows are linearized via `linearizeTable()` (`tableFormat.ts`) as `Column N: value`
  by default — generic labels, not markdown pipe-tables, and *not* real header text, because
  a PDF table's actual header row can fail to be captured reliably (it can wrap across even
  more physical lines than data rows) and a wrongly-trusted header silently drops that row's
  data and mislabels every other row (see "Where AI was wrong"). Real header labels (e.g.
  `Plan Tier: Starter`) are only used when the caller passes `hasReliableHeader: true` —
  currently only `docxParser.ts`, since mammoth's `<th>` structure is trustworthy in a way a
  PDF's wrapped physical lines are not. Each output line is self-contained regardless (no
  header to repeat when a table gets split across chunks).
- `services/retrieval.ts` always restricts vector search to each document's *active* version
  (`documents.active_version_id`) — this is what makes "don't answer from the old version"
  work. Don't query `chunks` without going through this join.
