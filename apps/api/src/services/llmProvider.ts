import { env } from "../config/env.js";

export type ChatMessage = { role: "system" | "user" | "assistant"; content: string };

interface LlmProvider {
  embed(texts: string[]): Promise<number[][]>;
  streamChat(messages: ChatMessage[]): AsyncGenerator<string>;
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
    const res = await fetch(`${this.base}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model: env.OLLAMA_CHAT_MODEL, messages, stream: true }),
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

  async embed(texts: string[]): Promise<number[][]> {
    const res = await fetch(`${this.base}/embeddings`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${this.key}` },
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

export const llm: LlmProvider =
  env.LLM_PROVIDER === "openai_compatible" ? new OpenAiCompatibleProvider() : new OllamaProvider();

export async function completeChat(messages: ChatMessage[]): Promise<string> {
  let out = "";
  for await (const token of llm.streamChat(messages)) out += token;
  return out;
}
