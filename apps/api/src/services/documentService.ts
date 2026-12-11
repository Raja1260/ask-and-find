import fs from "node:fs/promises";
import path from "node:path";
import { pool } from "../db/pool.js";
import { env } from "../config/env.js";
import { ingestQueue } from "../jobs/queue.js";

const ALLOWED_MIME_TYPES = new Set([
  "application/pdf",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "text/plain",
]);

export function assertSupportedMimeType(mimeType: string) {
  if (!ALLOWED_MIME_TYPES.has(mimeType)) {
    throw new Error(`Unsupported file type: ${mimeType}. Upload a PDF, .docx, or .txt file.`);
  }
}

async function storeFile(userId: string, documentId: string, versionId: string, filename: string, buffer: Buffer) {
  const ext = path.extname(filename);
  const dir = path.join(env.UPLOAD_DIR, userId, documentId);
  await fs.mkdir(dir, { recursive: true });
  const filePath = path.join(dir, `${versionId}${ext}`);
  await fs.writeFile(filePath, buffer);
  return filePath;
}

export async function createDocument(
  userId: string,
  title: string,
  file: { originalname: string; mimetype: string; buffer: Buffer },
) {
  assertSupportedMimeType(file.mimetype);
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const docResult = await client.query(
      "INSERT INTO documents (user_id, title) VALUES ($1, $2) RETURNING id",
      [userId, title],
    );
    const documentId = docResult.rows[0].id;

    const versionResult = await client.query(
      `INSERT INTO document_versions (document_id, user_id, version_number, original_filename, mime_type, file_path, status)
       VALUES ($1, $2, 1, $3, $4, '', 'pending') RETURNING id`,
      [documentId, userId, file.originalname, file.mimetype],
    );
    const versionId = versionResult.rows[0].id;

    const filePath = await storeFile(userId, documentId, versionId, file.originalname, file.buffer);
    await client.query("UPDATE document_versions SET file_path = $2 WHERE id = $1", [versionId, filePath]);

    await client.query("COMMIT");
    ingestQueue.add(versionId);
    return { documentId, versionId };
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

export async function addDocumentVersion(
  userId: string,
  documentId: string,
  file: { originalname: string; mimetype: string; buffer: Buffer },
) {
  assertSupportedMimeType(file.mimetype);
  const doc = await pool.query("SELECT id FROM documents WHERE id = $1 AND user_id = $2", [
    documentId,
    userId,
  ]);
  if (!doc.rowCount) throw new Error("Document not found");

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const maxVersion = await client.query(
      "SELECT COALESCE(MAX(version_number), 0) AS max FROM document_versions WHERE document_id = $1",
      [documentId],
    );
    const nextVersion = Number(maxVersion.rows[0].max) + 1;

    const versionResult = await client.query(
      `INSERT INTO document_versions (document_id, user_id, version_number, original_filename, mime_type, file_path, status)
       VALUES ($1, $2, $3, $4, $5, '', 'pending') RETURNING id`,
      [documentId, userId, nextVersion, file.originalname, file.mimetype],
    );
    const versionId = versionResult.rows[0].id;

    const filePath = await storeFile(userId, documentId, versionId, file.originalname, file.buffer);
    await client.query("UPDATE document_versions SET file_path = $2 WHERE id = $1", [versionId, filePath]);

    await client.query("COMMIT");
    ingestQueue.add(versionId);
    return { documentId, versionId };
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

export async function listDocuments(userId: string) {
  const result = await pool.query(
    `SELECT d.id, d.title, d.created_at, d.updated_at,
            av.id AS "activeVersionId", av.version_number AS "activeVersionNumber",
            av.status AS "activeVersionStatus", av.summary AS "activeVersionSummary",
            (SELECT COUNT(*) FROM document_versions v WHERE v.document_id = d.id) AS "versionCount"
     FROM documents d
     LEFT JOIN document_versions av ON av.id = d.active_version_id
     WHERE d.user_id = $1
     ORDER BY d.updated_at DESC`,
    [userId],
  );
  return result.rows;
}

export async function listVersions(userId: string, documentId: string) {
  const result = await pool.query(
    `SELECT id, version_number AS "versionNumber", original_filename AS "originalFilename",
            status, error_message AS "errorMessage", summary, created_at AS "createdAt"
     FROM document_versions
     WHERE document_id = $1 AND user_id = $2
     ORDER BY version_number DESC`,
    [documentId, userId],
  );
  return result.rows;
}

export async function setActiveVersion(userId: string, documentId: string, versionId: string) {
  const version = await pool.query(
    "SELECT id, status FROM document_versions WHERE id = $1 AND document_id = $2 AND user_id = $3",
    [versionId, documentId, userId],
  );
  if (!version.rowCount) throw new Error("Version not found");
  if (version.rows[0].status !== "ready") throw new Error("Only a fully processed version can be made active");

  await pool.query("UPDATE documents SET active_version_id = $2, updated_at = now() WHERE id = $1 AND user_id = $3", [
    documentId,
    versionId,
    userId,
  ]);
}

async function deleteVersionFile(filePath: string) {
  await fs.unlink(filePath).catch(() => undefined);
}

export async function deleteVersion(userId: string, documentId: string, versionId: string) {
  const version = await pool.query(
    "SELECT file_path FROM document_versions WHERE id = $1 AND document_id = $2 AND user_id = $3",
    [versionId, documentId, userId],
  );
  if (!version.rowCount) throw new Error("Version not found");

  await pool.query("DELETE FROM document_versions WHERE id = $1", [versionId]);
  await deleteVersionFile(version.rows[0].file_path);

  const remaining = await pool.query(
    `SELECT id FROM document_versions WHERE document_id = $1 ORDER BY version_number DESC LIMIT 1`,
    [documentId],
  );
  await pool.query("UPDATE documents SET active_version_id = $2, updated_at = now() WHERE id = $1", [
    documentId,
    remaining.rows[0]?.id ?? null,
  ]);
}

export async function deleteDocument(userId: string, documentId: string) {
  const versions = await pool.query(
    "SELECT file_path FROM document_versions WHERE document_id = $1 AND user_id = $2",
    [documentId, userId],
  );
  const result = await pool.query("DELETE FROM documents WHERE id = $1 AND user_id = $2", [
    documentId,
    userId,
  ]);
  if (!result.rowCount) throw new Error("Document not found");
  await Promise.all(versions.rows.map((v) => deleteVersionFile(v.file_path)));
}
