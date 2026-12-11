import fs from "node:fs/promises";
import pgvector from "pgvector";
import { pool } from "../db/pool.js";
import { parseDocument } from "./parsers/index.js";
import { chunkBlocks } from "./chunker.js";
import { llm, completeChat } from "./llmProvider.js";

const EMBED_BATCH_SIZE = 32;

async function generateSummary(fullText: string, title: string): Promise<string> {
  const excerpt = fullText.slice(0, 3000);
  return completeChat([
    {
      role: "system",
      content:
        "You summarize documents in 2-3 plain-English sentences so someone who hasn't read it knows what it contains. Be factual, do not speculate beyond the excerpt.",
    },
    { role: "user", content: `Document title: ${title}\n\nExcerpt:\n${excerpt}` },
  ]);
}

export async function ingestDocumentVersion(documentVersionId: string): Promise<void> {
  const versionResult = await pool.query(
    `SELECT dv.id, dv.document_id, dv.user_id, dv.file_path, dv.mime_type, d.title
     FROM document_versions dv JOIN documents d ON d.id = dv.document_id
     WHERE dv.id = $1`,
    [documentVersionId],
  );
  const version = versionResult.rows[0];
  if (!version) throw new Error(`Document version ${documentVersionId} not found`);

  await pool.query("UPDATE document_versions SET status = 'processing' WHERE id = $1", [
    documentVersionId,
  ]);

  try {
    const buffer = await fs.readFile(version.file_path);
    const blocks = await parseDocument(buffer, version.mime_type);
    if (blocks.length === 0) {
      throw new Error("No extractable text found in this file");
    }
    const chunks = chunkBlocks(blocks);

    for (let i = 0; i < chunks.length; i += EMBED_BATCH_SIZE) {
      const batch = chunks.slice(i, i + EMBED_BATCH_SIZE);
      const embeddings = await llm.embed(batch.map((c) => c.text));
      for (let j = 0; j < batch.length; j++) {
        await pool.query(
          `INSERT INTO chunks (document_version_id, user_id, chunk_index, content, is_table, page_number, embedding)
           VALUES ($1, $2, $3, $4, $5, $6, $7)`,
          [
            documentVersionId,
            version.user_id,
            i + j,
            batch[j].text,
            batch[j].isTable,
            batch[j].pageNumber ?? null,
            pgvector.toSql(embeddings[j]),
          ],
        );
      }
    }

    const fullText = blocks.map((b) => b.text).join("\n\n");
    const summary = await generateSummary(fullText, version.title).catch(() => null);

    await pool.query(
      "UPDATE document_versions SET status = 'ready', summary = $2 WHERE id = $1",
      [documentVersionId, summary],
    );
    await pool.query("UPDATE documents SET active_version_id = $2, updated_at = now() WHERE id = $1", [
      version.document_id,
      documentVersionId,
    ]);
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unknown ingestion error";
    await pool.query(
      "UPDATE document_versions SET status = 'failed', error_message = $2 WHERE id = $1",
      [documentVersionId, message],
    );
    throw err;
  }
}
