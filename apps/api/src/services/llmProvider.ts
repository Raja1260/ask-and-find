import { env } from "../config/env.js";

export type ChatMessage = { role: "system" | "user" | "assistant"; content: string };

interface LlmProvider {
  embed(texts: string[]): Promise<number[][]>;
  streamChat(messages: ChatMessage[]): AsyncGenerator<string>;
}

interface EmbedProvider {
  embed(texts: string[]): Promise<number[][]>;
}

class OllamaProvider implements LlmProvider {
  private base = env.OLLAMA_BASE_URL;

  async embed(texts: string[]): Promise<number[][]> {
    const res = await fetch(`${this.base}/api/embed`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model: env.OLLAMA_EMBED_MODEL, input: texts }),
    });
    if (!res.ok) throw new Error(`Ollama embed failed: ${res.status} ${await res.text()}`);
    const data = (await res.json()) as { embeddings: number[][] };
    return data.embeddings;
  }

  async *streamChat(messages: ChatMessage[]): AsyncGenerator<string> {
    // Ollama defaults to a small runtime context window regardless of what the model
    // itself supports (qwen2.5:3b supports 32768, but Ollama won't use anywhere near
    // that unless told to). Measured directly: the same RAG prompt with ~8 retrieved
    // chunks (~1800 tokens) silently got the wrong chunk's content with no override, and
    // correctly found the right one once num_ctx was set explicitly. Sized well above our
    // typical context (TOP_K chunks + system prompt) with headroom, well under the model's
    // 32768 ceiling.
    const res = await fetch(`${this.base}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model: env.OLLAMA_CHAT_MODEL,
        messages,
        stream: true,
        options: { num_ctx: 8192 },
      }),
    });
    if (!res.ok || !res.body) throw new Error(`Ollama chat failed: ${res.status} ${await res.text()}`);

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";
      for (const line of lines) {
        if (!line.trim()) continue;
        const parsed = JSON.parse(line) as { message?: { content?: string }; done?: boolean };
        if (parsed.message?.content) yield parsed.message.content;
      }
    }
  }
}

class OpenAiCompatibleProvider implements LlmProvider {
  private base = env.OPENAI_COMPATIBLE_BASE_URL!;
  private key = env.OPENAI_COMPATIBLE_API_KEY!;
  // Some hosted providers (Groq) serve chat completions but have no embeddings API at
  // all — falls back to the chat endpoint/key when a separate one isn't configured, for
  // providers that do serve both from one base URL.
  private embedBase = env.OPENAI_COMPATIBLE_EMBED_BASE_URL ?? env.OPENAI_COMPATIBLE_BASE_URL!;
  private embedKey = env.OPENAI_COMPATIBLE_EMBED_API_KEY ?? env.OPENAI_COMPATIBLE_API_KEY!;

  async embed(texts: string[]): Promise<number[][]> {
    const res = await fetch(`${this.embedBase}/embeddings`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${this.embedKey}` },
      body: JSON.stringify({ model: env.OPENAI_COMPATIBLE_EMBED_MODEL, input: texts }),
    });
    if (!res.ok) throw new Error(`Embedding provider failed: ${res.status} ${await res.text()}`);
    const data = (await res.json()) as { data: { embedding: number[] }[] };
    return data.data.map((d) => d.embedding);
  }

  async *streamChat(messages: ChatMessage[]): AsyncGenerator<string> {
    const res = await fetch(`${this.base}/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${this.key}` },
      body: JSON.stringify({ model: env.OPENAI_COMPATIBLE_CHAT_MODEL, messages, stream: true }),
    });
    if (!res.ok || !res.body) throw new Error(`Chat provider failed: ${res.status} ${await res.text()}`);

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed.startsWith("data:")) continue;
        const payload = trimmed.slice(5).trim();
        if (payload === "[DONE]") continue;
        const parsed = JSON.parse(payload) as { choices?: { delta?: { content?: string } }[] };
        const token = parsed.choices?.[0]?.delta?.content;
        if (token) yield token;
      }
    }
  }
}

// Cohere's embed API is request/response-shape-incompatible with the OpenAI-compatible
// `/embeddings` endpoint (nested `embeddings.float`, requires `input_type`), so it gets its
// own class rather than reusing OpenAiCompatibleProvider. Used for embeddings only — Cohere's
// free trial key has no equivalent free chat tier worth adding here.
class CohereProvider implements EmbedProvider {
  async embed(texts: string[]): Promise<number[][]> {
    const res = await fetch("https://api.cohere.com/v2/embed", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${env.COHERE_API_KEY}` },
      body: JSON.stringify({
        model: env.COHERE_EMBED_MODEL,
        texts,
        input_type: "search_document",
        embedding_types: ["float"],
        // Matches EMBEDDING_DIM/vector(768) without a migration — embed-v5.0-fast supports
        // selectable Matryoshka dimensions instead of a fixed output size.
        output_dimension: env.EMBEDDING_DIM,
      }),
    });
    if (!res.ok) throw new Error(`Cohere embed failed: ${res.status} ${await res.text()}`);
    const data = (await res.json()) as { embeddings: { float: number[][] } };
    return data.embeddings.float;
  }
}

// Chat and embeddings are selected independently (EMBED_PROVIDER falls back to
// LLM_PROVIDER) so e.g. chat can run on one hosted provider while embeddings run on
// another (Groq has no embeddings API at all), without either provider having to
// implement both.
const ollama = new OllamaProvider();
const openAiCompatible = new OpenAiCompatibleProvider();
const cohere = new CohereProvider();
const chatImpl = env.LLM_PROVIDER === "openai_compatible" ? openAiCompatible : ollama;
const embedProviderName = env.EMBED_PROVIDER ?? env.LLM_PROVIDER;
const embedImpl: EmbedProvider =
  embedProviderName === "cohere" ? cohere : embedProviderName === "openai_compatible" ? openAiCompatible : ollama;

export const llm: LlmProvider = {
  embed: (texts) => embedImpl.embed(texts),
  streamChat: (messages) => chatImpl.streamChat(messages),
};

export async function completeChat(messages: ChatMessage[]): Promise<string> {
  let out = "";
  for await (const token of llm.streamChat(messages)) out += token;
  return out;
}
