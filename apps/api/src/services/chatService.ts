import { llm } from "./llmProvider.js";
import { retrieveChunks, RELEVANCE_THRESHOLD, type RetrievedChunk } from "./retrieval.js";

export interface Citation {
  documentId: string;
  documentTitle: string;
  pageNumber: number | null;
  snippet: string;
}

export type ChatEvent = { type: "token"; value: string } | { type: "done"; citations: Citation[] };

const NO_ANSWER_MESSAGE =
  "I don't have enough information in your documents to answer that confidently. Try rephrasing, or upload a document that covers this.";

// One citation per chunk, in the same order given to the model — never deduplicated.
// The model is told "[N] = the Nth excerpt below" and cites inline using that number; if
// this list were deduplicated it would renumber, so a model-cited "[4]" could point past
// the end of a shorter deduplicated list (observed in testing: real mismatch between the
// inline citation and the rendered list). A repeated page appearing twice in the list is
// a cosmetic redundancy; a citation number that points at nothing is a trust problem.
function toCitations(chunks: RetrievedChunk[]): Citation[] {
  return chunks.map((chunk) => ({
    documentId: chunk.documentId,
    documentTitle: chunk.documentTitle,
    pageNumber: chunk.pageNumber,
    snippet: chunk.content.slice(0, 220),
  }));
}

export async function* streamAnswer(
  userId: string,
  question: string,
  documentId: string | null,
): AsyncGenerator<ChatEvent> {
  const chunks = await retrieveChunks(userId, question, documentId);

  // The threshold decides whether we're confident enough to attempt an answer at all
  // (based on the best match) — it must not cherry-pick which retrieved chunks the model
  // sees. A chunk can score lower than another chunk in the same document while still
  // holding the actual answer (e.g. a terse table row vs. a more "wordy" neighboring
  // paragraph); excluding it individually can leave the model with only the wrong chunk.
  if ((chunks[0]?.similarity ?? 0) < RELEVANCE_THRESHOLD) {
    yield { type: "token", value: NO_ANSWER_MESSAGE };
    yield { type: "done", citations: [] };
    return;
  }

  const context = chunks
    .map((c, i) => `[${i + 1}] (from "${c.documentTitle}"${c.pageNumber ? `, page ${c.pageNumber}` : ""})\n${c.content}`)
    .join("\n\n");

  const systemPrompt = `You are a strict document question-answering assistant. Rules, in priority order:
1. Answer ONLY using facts stated in the numbered excerpts below. Cite every claim inline with [1], [2], etc. matching the excerpt number.
2. If the excerpts do not contain the answer, respond with exactly: "I don't have enough information in your documents to answer that." Nothing else.
3. Never use outside knowledge, even for things you're confident about (geography, history, common facts, etc.) — if it's not in the excerpts, rule 2 applies, with no exceptions.
An off-topic or outside-knowledge answer is worse than refusing to answer.`;

  const messages = [
    { role: "system" as const, content: systemPrompt },
    { role: "user" as const, content: `Document excerpts:\n\n${context}\n\nQuestion: ${question}` },
  ];

  let fullAnswer = "";
  for await (const token of llm.streamChat(messages)) {
    fullAnswer += token;
    yield { type: "token", value: token };
  }

  const refused = fullAnswer.trim().toLowerCase().startsWith("i don't have enough information");
  yield { type: "done", citations: refused ? [] : toCitations(chunks) };
}
