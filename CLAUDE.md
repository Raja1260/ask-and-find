# CLAUDE.md

Guidance for AI coding assistants (Claude Code, Cursor, etc.) working in this repo.

## What this is

Ask&Find — a RAG "chat with your documents" app. TypeScript monorepo: Next.js + Tailwind
frontend (`apps/web`), Express backend (`apps/api`), shared types (`packages/shared`).
Everything is open source and self-hostable: Postgres+pgvector for storage/vector search,
Ollama for LLM + embeddings (open-weight models, no proprietary API calls), Docker Compose
+ Caddy for deployment.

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
uncovered → refusal. See `services/retrieval.ts` and `services/chatService.ts`.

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
  add a new provider, implement the same `embed()` / `streamChat()` interface — don't leak
  provider-specific request shapes into callers.
- `services/parsers/` extracts text (and heuristically detects tables) from PDF/docx/txt.
  Table detection in PDFs (`pdfParser.ts`) is a layout heuristic based on x-coordinate gaps,
  not a real layout model — it will misfire on unusual table shapes. This is a known
  limitation, documented in the README's "risks" section, not a bug to silently "fix" by
  adding complexity unless asked.
- `services/retrieval.ts` always restricts vector search to each document's *active* version
  (`documents.active_version_id`) — this is what makes "don't answer from the old version"
  work. Don't query `chunks` without going through this join.
