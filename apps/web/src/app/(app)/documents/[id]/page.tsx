"use client";

import { useCallback, useEffect, useState } from "react";
import { useParams, useRouter } from "next/navigation";
import { documents, chat, type DocumentVersionSummary } from "@/lib/api";

export default function DocumentDetailPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const [versions, setVersions] = useState<DocumentVersionSummary[]>([]);
  const [busy, setBusy] = useState(false);

  const refresh = useCallback(async () => {
    setVersions(await documents.listVersions(id));
  }, [id]);

  useEffect(() => {
    refresh();
    const interval = setInterval(refresh, 3000);
    return () => clearInterval(interval);
  }, [refresh]);

  const onUploadNewVersion = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setBusy(true);
    try {
      await documents.addVersion(id, file);
      await refresh();
    } finally {
      setBusy(false);
      e.target.value = "";
    }
  };

  const onSetActive = async (versionId: string) => {
    setBusy(true);
    try {
      await documents.setActiveVersion(id, versionId);
      await refresh();
    } finally {
      setBusy(false);
    }
  };

  const onDeleteVersion = async (versionId: string) => {
    if (!confirm("Delete this version permanently? This cannot be undone.")) return;
    await documents.deleteVersion(id, versionId);
    await refresh();
  };

  const onChatWithDocument = async () => {
    const conversation = await chat.createConversation("document", id);
    router.push(`/chat?conversation=${conversation.id}`);
  };

  const activeVersion = versions.find((v) => v.status === "ready");

  return (
    <div className="mx-auto w-full max-w-3xl flex-1 space-y-6 px-4 py-8 sm:px-6 sm:py-10">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <h1 className="text-lg font-semibold">Version history</h1>
        <div className="flex flex-wrap gap-2 sm:gap-3">
          <label className="cursor-pointer rounded-lg border border-neutral-300 px-3 py-1.5 text-sm font-medium dark:border-neutral-700">
            Upload new version
            <input type="file" accept=".pdf,.docx,.txt" className="hidden" onChange={onUploadNewVersion} />
          </label>
          <button
            onClick={onChatWithDocument}
            disabled={!activeVersion}
            className="rounded-lg bg-neutral-900 px-3 py-1.5 text-sm font-medium text-white disabled:opacity-50 dark:bg-white dark:text-neutral-900"
          >
            Chat with this document
          </button>
        </div>
      </div>

      <div className="space-y-3">
        {versions.map((v) => (
          <div key={v.id} className="rounded-xl border border-neutral-200 p-4 dark:border-neutral-800">
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <span className="font-medium">v{v.versionNumber}</span>
                <span className="text-sm text-neutral-500">{v.originalFilename}</span>
                <span className="text-xs text-neutral-400">{new Date(v.createdAt).toLocaleString()}</span>
              </div>
              <div className="flex flex-wrap items-center gap-3 text-sm">
                <span className="text-neutral-500">{v.status}</span>
                {v.status === "ready" && (
                  <button disabled={busy} onClick={() => onSetActive(v.id)} className="font-medium underline">
                    Make active
                  </button>
                )}
                <button onClick={() => onDeleteVersion(v.id)} className="font-medium text-red-600 underline">
                  Delete
                </button>
              </div>
            </div>
            {v.status === "failed" && v.errorMessage && (
              <p className="mt-2 text-sm text-red-600">{v.errorMessage}</p>
            )}
            {v.summary && <p className="mt-2 text-sm text-neutral-500">{v.summary}</p>}
          </div>
        ))}
      </div>
    </div>
  );
}
