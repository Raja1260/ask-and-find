"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { useSearchParams } from "next/navigation";
import { chat, type ChatMessage, type Conversation } from "@/lib/api";

export default function ChatPage() {
  const searchParams = useSearchParams();
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [draft, setDraft] = useState<ChatMessage | null>(null);
  const [input, setInput] = useState("");
  const [sending, setSending] = useState(false);
  const bottomRef = useRef<HTMLDivElement>(null);

  const refreshConversations = useCallback(async () => {
    const list = await chat.listConversations();
    setConversations(list);
    return list;
  }, []);

  useEffect(() => {
    refreshConversations().then((list) => {
      const fromQuery = searchParams.get("conversation");
      if (fromQuery) setActiveId(fromQuery);
      else if (list.length > 0) setActiveId(list[0].id);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!activeId) {
      setMessages([]);
      return;
    }
    chat.listMessages(activeId).then(setMessages);
  }, [activeId]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, draft]);

  const onNewConversation = async () => {
    const conversation = await chat.createConversation("all");
    await refreshConversations();
    setActiveId(conversation.id);
  };

  const onDeleteConversation = async (id: string) => {
    await chat.deleteConversation(id);
    const list = await refreshConversations();
    if (activeId === id) setActiveId(list[0]?.id ?? null);
  };

  const draftContentRef = useRef("");

  const onSend = async (e: FormEvent) => {
    e.preventDefault();
    if (!input.trim() || !activeId || sending) return;
    const question = input.trim();
    setInput("");
    setSending(true);

    const userMsgId = `local-${Date.now()}-user`;
    const assistantMsgId = `local-${Date.now()}-assistant`;
    draftContentRef.current = "";

    setMessages((prev) => [
      ...prev,
      { id: userMsgId, role: "user", content: question, citations: null, createdAt: new Date().toISOString() },
    ]);
    setDraft({ id: assistantMsgId, role: "assistant", content: "", citations: null, createdAt: new Date().toISOString() });

    await chat.sendMessage(
      activeId,
      question,
      (token) => {
        draftContentRef.current += token;
        setDraft((prev) => (prev ? { ...prev, content: draftContentRef.current } : prev));
      },
      (citations) => {
        setMessages((msgs) => [
          ...msgs,
          { id: assistantMsgId, role: "assistant", content: draftContentRef.current, citations, createdAt: new Date().toISOString() },
        ]);
        setDraft(null);
        setSending(false);
      },
      (errorMessage) => {
        setMessages((msgs) => [
          ...msgs,
          { id: assistantMsgId, role: "assistant", content: `⚠️ ${errorMessage}`, citations: null, createdAt: new Date().toISOString() },
        ]);
        setDraft(null);
        setSending(false);
      },
    );
  };

  const activeConversation = conversations.find((c) => c.id === activeId);

  return (
    <div className="relative flex flex-1 overflow-hidden">
      {sidebarOpen && (
        <div className="absolute inset-0 z-20 bg-black/30 md:hidden" onClick={() => setSidebarOpen(false)} />
      )}

      <aside
        className={`absolute inset-y-0 left-0 z-30 flex w-64 shrink-0 flex-col overflow-y-auto border-r border-neutral-200 bg-white p-4 transition-transform duration-200 dark:border-neutral-800 dark:bg-neutral-950 md:static md:z-auto md:translate-x-0 ${
          sidebarOpen ? "translate-x-0" : "-translate-x-full"
        }`}
      >
        <button
          onClick={() => {
            onNewConversation();
            setSidebarOpen(false);
          }}
          className="w-full rounded-lg border border-neutral-300 px-3 py-2 text-sm font-medium dark:border-neutral-700"
        >
          + New chat
        </button>
        <div className="mt-4 space-y-1">
          {conversations.map((c) => (
            <div key={c.id} className="group flex items-center justify-between rounded-lg">
              <button
                onClick={() => {
                  setActiveId(c.id);
                  setSidebarOpen(false);
                }}
                className={`flex-1 truncate rounded-lg px-3 py-2 text-left text-sm ${
                  activeId === c.id ? "bg-neutral-100 dark:bg-neutral-900" : "hover:bg-neutral-50 dark:hover:bg-neutral-900/50"
                }`}
              >
                {c.title}
                {c.scope === "document" && <span className="ml-1 text-xs text-neutral-400">(1 doc)</span>}
              </button>
              <button
                onClick={() => onDeleteConversation(c.id)}
                className="px-2 text-xs text-red-600 opacity-100 md:opacity-0 md:group-hover:opacity-100"
              >
                ✕
              </button>
            </div>
          ))}
        </div>
      </aside>

      <section className="flex flex-1 flex-col overflow-hidden">
        <div className="flex items-center gap-2 border-b border-neutral-200 p-3 dark:border-neutral-800 md:hidden">
          <button
            onClick={() => setSidebarOpen(true)}
            className="rounded-lg border border-neutral-300 px-3 py-1.5 text-sm font-medium dark:border-neutral-700"
          >
            ☰
          </button>
          <span className="truncate text-sm font-medium">{activeConversation?.title ?? "Chat"}</span>
        </div>

        <div className="flex-1 space-y-4 overflow-y-auto px-4 py-6 sm:px-6">
          {!activeId && (
            <p className="text-sm text-neutral-500">Start a new chat, or pick one from the sidebar.</p>
          )}
          {messages.map((m) => (
            <MessageBubble key={m.id} message={m} />
          ))}
          {draft && <MessageBubble message={draft} streaming />}
          <div ref={bottomRef} />
        </div>
        {activeId && (
          <form onSubmit={onSend} className="flex gap-2 border-t border-neutral-200 p-3 sm:gap-3 sm:p-4 dark:border-neutral-800">
            <input
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder="Ask a question about your documents…"
              className="flex-1 rounded-lg border border-neutral-300 px-3 py-2 text-sm outline-none focus:border-neutral-500 dark:border-neutral-700 dark:bg-neutral-900"
            />
            <button
              type="submit"
              disabled={sending || !input.trim()}
              className="shrink-0 rounded-lg bg-neutral-900 px-4 py-2 text-sm font-medium text-white disabled:opacity-50 dark:bg-white dark:text-neutral-900"
            >
              Send
            </button>
          </form>
        )}
      </section>
    </div>
  );
}

function MessageBubble({ message, streaming }: { message: ChatMessage; streaming?: boolean }) {
  const isUser = message.role === "user";
  return (
    <div className={`flex ${isUser ? "justify-end" : "justify-start"}`}>
      <div
        className={`max-w-[75%] rounded-xl px-4 py-2 text-sm ${
          isUser
            ? "bg-neutral-900 text-white dark:bg-white dark:text-neutral-900"
            : "bg-neutral-100 dark:bg-neutral-900"
        }`}
      >
        <p className="whitespace-pre-wrap">
          {message.content}
          {streaming && <span className="animate-pulse">▍</span>}
        </p>
        {message.citations && message.citations.length > 0 && (
          <div className="mt-2 space-y-1 border-t border-neutral-300/50 pt-2 dark:border-neutral-700/50">
            {message.citations.map((c, i) => (
              <div key={i} className="text-xs text-neutral-500">
                [{i + 1}] {c.documentTitle}
                {c.pageNumber ? `, page ${c.pageNumber}` : ""}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
