import pgvector from "pgvector";
import { pool } from "../db/pool.js";
import { llm } from "./llmProvider.js";

export interface RetrievedChunk {
  id: string;
  content: string;
  isTable: boolean;
  pageNumber: number | null;
  documentId: string;
  documentTitle: string;
  similarity: number;
}

// Calibrated against nomic-embed-text: unrelated short questions still score ~0.37-0.45
// cosine similarity against any chunk (embedding models have a similarity "floor" for
// short text pairs, not near zero). A genuinely relevant question scored ~0.76 in testing.
// 0.3 let unrelated questions through; 0.55 sits safely between the floor and real matches.
export const RELEVANCE_THRESHOLD = 0.55;
const TOP_K = 8;

export async function retrieveChunks(
  userId: string,
  question: string,
  documentId: string | null,
): Promise<RetrievedChunk[]> {
  const [queryEmbedding] = await llm.embed([question]);

  const result = await pool.query(
    `SELECT c.id, c.content, c.is_table AS "isTable", c.page_number AS "pageNumber",
            d.id AS "documentId", d.title AS "documentTitle",
            1 - (c.embedding <=> $1) AS similarity
     FROM chunks c
     JOIN document_versions dv ON dv.id = c.document_version_id
     JOIN documents d ON d.id = dv.document_id
     WHERE c.user_id = $2
       AND dv.id = d.active_version_id
       AND ($3::uuid IS NULL OR d.id = $3)
     ORDER BY c.embedding <=> $1
     LIMIT $4`,
    [pgvector.toSql(queryEmbedding), userId, documentId, TOP_K],
  );

  return result.rows;
}
