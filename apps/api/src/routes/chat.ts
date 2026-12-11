import { Router } from "express";
import { z } from "zod";
import { pool } from "../db/pool.js";
import { requireAuth } from "../middleware/auth.js";
import { streamAnswer } from "../services/chatService.js";

export const chatRouter = Router();
chatRouter.use(requireAuth);

const createConversationSchema = z.object({
  title: z.string().optional(),
  scope: z.enum(["all", "document"]).default("all"),
  documentId: z.string().uuid().optional(),
});

chatRouter.get("/conversations", async (req, res) => {
  const result = await pool.query(
    `SELECT c.id, c.title, c.scope, c.document_id AS "documentId", c.created_at AS "createdAt"
     FROM conversations c WHERE c.user_id = $1 ORDER BY c.created_at DESC`,
    [req.userId],
  );
  res.json(result.rows);
});

chatRouter.post("/conversations", async (req, res) => {
  const parsed = createConversationSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.flatten() });
    return;
  }
  const { title, scope, documentId } = parsed.data;
  const result = await pool.query(
    `INSERT INTO conversations (user_id, title, scope, document_id) VALUES ($1, $2, $3, $4)
     RETURNING id, title, scope, document_id AS "documentId", created_at AS "createdAt"`,
    [req.userId, title ?? "New chat", scope, documentId ?? null],
  );
  res.status(201).json(result.rows[0]);
});

chatRouter.delete("/conversations/:id", async (req, res) => {
  const result = await pool.query("DELETE FROM conversations WHERE id = $1 AND user_id = $2", [
    req.params.id,
    req.userId,
  ]);
  if (!result.rowCount) {
    res.status(404).json({ error: "Conversation not found" });
    return;
  }
  res.status(204).end();
});

chatRouter.get("/conversations/:id/messages", async (req, res) => {
  const convo = await pool.query("SELECT id FROM conversations WHERE id = $1 AND user_id = $2", [
    req.params.id,
    req.userId,
  ]);
  if (!convo.rowCount) {
    res.status(404).json({ error: "Conversation not found" });
    return;
  }
  const result = await pool.query(
    `SELECT id, role, content, citations, created_at AS "createdAt"
     FROM chat_messages WHERE conversation_id = $1 ORDER BY created_at ASC`,
    [req.params.id],
  );
  res.json(result.rows);
});

const sendMessageSchema = z.object({ content: z.string().min(1) });

chatRouter.post("/conversations/:id/messages", async (req, res) => {
  const parsed = sendMessageSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.flatten() });
    return;
  }

  const convo = await pool.query(
    "SELECT id, scope, document_id AS \"documentId\" FROM conversations WHERE id = $1 AND user_id = $2",
    [req.params.id, req.userId],
  );
  if (!convo.rowCount) {
    res.status(404).json({ error: "Conversation not found" });
    return;
  }
  const conversation = convo.rows[0];
  const question = parsed.data.content;

  await pool.query(
    "INSERT INTO chat_messages (conversation_id, role, content) VALUES ($1, 'user', $2)",
    [req.params.id, question],
  );

  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Connection", "keep-alive");
  res.flushHeaders();

  let fullAnswer = "";
  try {
    for await (const event of streamAnswer(
      req.userId!,
      question,
      conversation.scope === "document" ? conversation.documentId : null,
    )) {
      if (event.type === "token") {
        fullAnswer += event.value;
        res.write(`event: token\ndata: ${JSON.stringify({ value: event.value })}\n\n`);
      } else {
        await pool.query(
          "INSERT INTO chat_messages (conversation_id, role, content, citations) VALUES ($1, 'assistant', $2, $3)",
          [req.params.id, fullAnswer, JSON.stringify(event.citations)],
        );
        res.write(`event: done\ndata: ${JSON.stringify({ citations: event.citations })}\n\n`);
      }
    }
  } catch (err) {
    res.write(`event: error\ndata: ${JSON.stringify({ error: err instanceof Error ? err.message : "Chat failed" })}\n\n`);
  }
  res.end();
});
