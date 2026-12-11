import "dotenv/config";
import { z } from "zod";

const schema = z.object({
  PORT: z.coerce.number().default(4000),
  DATABASE_URL: z.string().min(1),
  JWT_SECRET: z.string().min(16),
  UPLOAD_DIR: z.string().default("./uploads"),
  EMBEDDING_DIM: z.coerce.number().default(768),
  LLM_PROVIDER: z.enum(["ollama", "openai_compatible"]).default("ollama"),
  // Independent from LLM_PROVIDER so chat and embeddings can come from different
  // backends (e.g. chat via a hosted provider, embeddings via a different hosted provider,
  // since Groq has no embeddings API). Defaults to LLM_PROVIDER's value when unset.
  EMBED_PROVIDER: z.enum(["ollama", "openai_compatible", "cohere"]).optional(),
  COHERE_API_KEY: z.string().optional(),
  COHERE_EMBED_MODEL: z.string().default("embed-v5.0-fast"),
  OLLAMA_BASE_URL: z.string().default("http://127.0.0.1:11434"),
  OLLAMA_CHAT_MODEL: z.string().default("qwen2.5:3b"),
  OLLAMA_EMBED_MODEL: z.string().default("nomic-embed-text"),
  OPENAI_COMPATIBLE_BASE_URL: z.string().optional(),
  OPENAI_COMPATIBLE_API_KEY: z.string().optional(),
  OPENAI_COMPATIBLE_CHAT_MODEL: z.string().optional(),
  OPENAI_COMPATIBLE_EMBED_MODEL: z.string().optional(),
  // Separate endpoint for embeddings, since some hosted providers (e.g. Groq) serve chat
  // completions but have no embeddings API at all. Falls back to the chat endpoint/key
  // above when unset, for providers that do serve both from one base URL.
  OPENAI_COMPATIBLE_EMBED_BASE_URL: z.string().optional(),
  OPENAI_COMPATIBLE_EMBED_API_KEY: z.string().optional(),
  WEB_ORIGIN: z.string().default("http://localhost:3000"),
});

export const env = schema.parse(process.env);
