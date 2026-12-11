const API_URL = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:4000";

export interface DocumentSummary {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  activeVersionId: string | null;
  activeVersionNumber: number | null;
  activeVersionStatus: "pending" | "processing" | "ready" | "failed" | null;
  activeVersionSummary: string | null;
  versionCount: number;
}

export interface DocumentVersionSummary {
  id: string;
  versionNumber: number;
  originalFilename: string;
  status: "pending" | "processing" | "ready" | "failed";
  errorMessage: string | null;
  summary: string | null;
  createdAt: string;
}

export interface Citation {
  documentId: string;
  documentTitle: string;
  pageNumber: number | null;
  snippet: string;
}

export interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  citations: Citation[] | null;
  createdAt: string;
}

export interface Conversation {
  id: string;
  title: string;
  scope: "all" | "document";
  documentId: string | null;
  createdAt: string;
}

function getToken(): string | null {
  if (typeof window === "undefined") return null;
  return localStorage.getItem("token");
}

function wait(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const token = getToken();
  const headers = {
    ...(init?.body && !(init.body instanceof FormData) ? { "Content-Type": "application/json" } : {}),
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    ...init?.headers,
  };

  let res: Response;
  try {
    res = await fetch(`${API_URL}${path}`, { ...init, headers });
  } catch {
    // A free-tier Render instance that's been idle 15+ min fails the very first request
    // while it cold-starts, which the browser reports as a generic network/CORS-looking
    // failure rather than a slow response. One retry after the typical wake-up window
    // covers that case without adding retry logic to every call site.
    await wait(5000);
    res = await fetch(`${API_URL}${path}`, { ...init, headers });
  }

  if (!res.ok) {
    const body = await res.json().catch(() => ({ error: res.statusText }));
    throw new Error(typeof body.error === "string" ? body.error : "Request failed");
  }
  if (res.status === 204) return undefined as T;
  return res.json() as Promise<T>;
}

export const auth = {
  async signup(email: string, password: string) {
    return request<{ token: string; user: { id: string; email: string } }>("/api/auth/signup", {
      method: "POST",
      body: JSON.stringify({ email, password }),
    });
  },
  async login(email: string, password: string) {
    return request<{ token: string; user: { id: string; email: string } }>("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ email, password }),
    });
  },
};

export const documents = {
  list: () => request<DocumentSummary[]>("/api/documents"),
  upload: (title: string, file: File) => {
    const form = new FormData();
    form.append("title", title);
    form.append("file", file);
    return request<{ documentId: string; versionId: string }>("/api/documents", {
      method: "POST",
      body: form,
    });
  },
  listVersions: (documentId: string) =>
    request<DocumentVersionSummary[]>(`/api/documents/${documentId}/versions`),
  addVersion: (documentId: string, file: File) => {
    const form = new FormData();
    form.append("file", file);
    return request<{ documentId: string; versionId: string }>(`/api/documents/${documentId}/versions`, {
      method: "POST",
      body: form,
    });
  },
  setActiveVersion: (documentId: string, versionId: string) =>
    request<void>(`/api/documents/${documentId}/active-version`, {
      method: "PUT",
      body: JSON.stringify({ versionId }),
    }),
  deleteVersion: (documentId: string, versionId: string) =>
    request<void>(`/api/documents/${documentId}/versions/${versionId}`, { method: "DELETE" }),
  delete: (documentId: string) => request<void>(`/api/documents/${documentId}`, { method: "DELETE" }),
};

export const chat = {
  listConversations: () => request<Conversation[]>("/api/chat/conversations"),
  createConversation: (scope: "all" | "document", documentId?: string, title?: string) =>
    request<Conversation>("/api/chat/conversations", {
      method: "POST",
      body: JSON.stringify({ scope, documentId, title }),
    }),
  deleteConversation: (id: string) =>
    request<void>(`/api/chat/conversations/${id}`, { method: "DELETE" }),
  listMessages: (conversationId: string) =>
    request<ChatMessage[]>(`/api/chat/conversations/${conversationId}/messages`),

  async sendMessage(
    conversationId: string,
    content: string,
    onToken: (value: string) => void,
    onDone: (citations: Citation[]) => void,
    onError: (message: string) => void,
  ) {
    const token = getToken();
    const res = await fetch(`${API_URL}/api/chat/conversations/${conversationId}/messages`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({ content }),
    });
    if (!res.ok || !res.body) {
      onError("Failed to reach the server");
      return;
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const events = buffer.split("\n\n");
      buffer = events.pop() ?? "";
      for (const rawEvent of events) {
        const lines = rawEvent.split("\n");
        const eventType = lines.find((l) => l.startsWith("event:"))?.slice(6).trim();
        const dataLine = lines.find((l) => l.startsWith("data:"))?.slice(5).trim();
        if (!eventType || !dataLine) continue;
        const data = JSON.parse(dataLine);
        if (eventType === "token") onToken(data.value);
        else if (eventType === "done") onDone(data.citations);
        else if (eventType === "error") onError(data.error);
      }
    }
  },
};
