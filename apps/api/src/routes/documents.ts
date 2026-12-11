import { Router } from "express";
import multer from "multer";
import { requireAuth } from "../middleware/auth.js";
import {
  createDocument,
  addDocumentVersion,
  listDocuments,
  listVersions,
  setActiveVersion,
  deleteVersion,
  deleteDocument,
} from "../services/documentService.js";

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 25 * 1024 * 1024 } });

export const documentsRouter = Router();
documentsRouter.use(requireAuth);

documentsRouter.get("/", async (req, res) => {
  res.json(await listDocuments(req.userId!));
});

documentsRouter.post("/", upload.single("file"), async (req, res) => {
  if (!req.file) {
    res.status(400).json({ error: "No file uploaded" });
    return;
  }
  const title = (req.body.title as string | undefined)?.trim() || req.file.originalname;
  try {
    const result = await createDocument(req.userId!, title, {
      originalname: req.file.originalname,
      mimetype: req.file.mimetype,
      buffer: req.file.buffer,
    });
    res.status(201).json(result);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : "Upload failed" });
  }
});

documentsRouter.get("/:id/versions", async (req, res) => {
  res.json(await listVersions(req.userId!, req.params.id));
});

documentsRouter.post("/:id/versions", upload.single("file"), async (req, res) => {
  if (!req.file) {
    res.status(400).json({ error: "No file uploaded" });
    return;
  }
  try {
    const result = await addDocumentVersion(req.userId!, req.params.id, {
      originalname: req.file.originalname,
      mimetype: req.file.mimetype,
      buffer: req.file.buffer,
    });
    res.status(201).json(result);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : "Upload failed" });
  }
});

documentsRouter.put("/:id/active-version", async (req, res) => {
  const { versionId } = req.body as { versionId?: string };
  if (!versionId) {
    res.status(400).json({ error: "versionId is required" });
    return;
  }
  try {
    await setActiveVersion(req.userId!, req.params.id, versionId);
    res.status(204).end();
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : "Failed to set active version" });
  }
});

documentsRouter.delete("/:id/versions/:versionId", async (req, res) => {
  try {
    await deleteVersion(req.userId!, req.params.id, req.params.versionId);
    res.status(204).end();
  } catch (err) {
    res.status(404).json({ error: err instanceof Error ? err.message : "Version not found" });
  }
});

documentsRouter.delete("/:id", async (req, res) => {
  try {
    await deleteDocument(req.userId!, req.params.id);
    res.status(204).end();
  } catch (err) {
    res.status(404).json({ error: err instanceof Error ? err.message : "Document not found" });
  }
});
