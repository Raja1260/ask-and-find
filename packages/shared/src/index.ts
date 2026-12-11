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
