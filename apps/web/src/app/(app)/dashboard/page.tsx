"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import { documents, type DocumentSummary } from "@/lib/api";

const STATUS_STYLES: Record<string, string> = {
  pending: "bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300",
  processing: "bg-blue-100 text-blue-800 dark:bg-blue-950 dark:text-blue-300",
  ready: "bg-green-100 text-green-800 dark:bg-green-950 dark:text-green-300",
  failed: "bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-300",
};

export default function DashboardPage() {
  const [docs, setDocs] = useState<DocumentSummary[]>([]);
  const [title, setTitle] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const refresh = useCallback(async () => {
    setDocs(await documents.list());
  }, []);

  useEffect(() => {
    refresh();
    const interval = setInterval(refresh, 3000);
    return () => clearInterval(interval);
  }, [refresh]);

  const onUpload = async (e: FormEvent) => {
    e.preventDefault();
    if (!file) return;
    setError(null);
    setUploading(true);
    try {
      await documents.upload(title || file.name, file);
      setTitle("");
      setFile(null);
      if (fileInputRef.current) fileInputRef.current.value = "";
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Upload failed");
    } finally {
      setUploading(false);
    }
  };

  const onDelete = async (id: string) => {
    if (!confirm("Delete this document and all its versions permanently? This cannot be undone.")) return;
    await documents.delete(id);
    await refresh();
  };

  return (
    <div className="mx-auto w-full max-w-3xl flex-1 space-y-8 px-4 py-8 sm:px-6 sm:py-10">
      <section>
        <h1 className="text-lg font-semibold">Your documents</h1>
        <form onSubmit={onUpload} className="mt-4 flex flex-wrap items-end gap-3 rounded-xl border border-neutral-200 p-4 dark:border-neutral-800">
          <div className="flex-1 min-w-[180px]">
            <label className="mb-1 block text-sm font-medium">Title (optional)</label>
            <input
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="e.g. Q3 contract"
              className="w-full rounded-lg border border-neutral-300 px-3 py-2 text-sm outline-none focus:border-neutral-500 dark:border-neutral-700 dark:bg-neutral-900"
            />
          </div>
          <div>
            <label className="mb-1 block text-sm font-medium">File</label>
            <input
              ref={fileInputRef}
              type="file"
              accept=".pdf,.docx,.txt"
              required
              onChange={(e) => setFile(e.target.files?.[0] ?? null)}
              className="text-sm"
            />
          </div>
          <button
            type="submit"
            disabled={uploading || !file}
            className="rounded-lg bg-neutral-900 px-4 py-2 text-sm font-medium text-white disabled:opacity-50 dark:bg-white dark:text-neutral-900"
          >
            {uploading ? "Uploading…" : "Upload"}
          </button>
        </form>
        {error && <p className="mt-2 text-sm text-red-600">{error}</p>}
        <p className="mt-2 text-xs text-neutral-500">PDF, .docx, or .txt. Max 25MB.</p>
      </section>

      <section className="space-y-3">
        {docs.length === 0 && (
          <p className="text-sm text-neutral-500">No documents yet. Upload one to start chatting with it.</p>
        )}
        {docs.map((doc) => {
          const status = doc.activeVersionStatus ?? "pending";
          return (
            <div
              key={doc.id}
              className="flex flex-col gap-3 rounded-xl border border-neutral-200 p-4 sm:flex-row sm:items-center sm:justify-between dark:border-neutral-800"
            >
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <Link href={`/documents/${doc.id}`} className="font-medium hover:underline">
                    {doc.title}
                  </Link>
                  <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${STATUS_STYLES[status]}`}>
                    {status}
                  </span>
                  {doc.versionCount > 1 && (
                    <span className="text-xs text-neutral-500">v{doc.activeVersionNumber} of {doc.versionCount}</span>
                  )}
                </div>
                {doc.activeVersionSummary && (
                  <p className="mt-1 truncate text-sm text-neutral-500">{doc.activeVersionSummary}</p>
                )}
              </div>
              <div className="flex shrink-0 items-center gap-3 text-sm sm:pl-4">
                <Link href={`/documents/${doc.id}`} className="font-medium text-neutral-600 hover:underline dark:text-neutral-300">
                  Manage
                </Link>
                <button onClick={() => onDelete(doc.id)} className="font-medium text-red-600 hover:underline">
                  Delete
                </button>
              </div>
            </div>
          );
        })}
      </section>
    </div>
  );
}
