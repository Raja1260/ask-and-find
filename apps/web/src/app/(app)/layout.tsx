"use client";

import { useEffect } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useAuth } from "@/lib/auth-context";

export default function AppLayout({ children }: { children: React.ReactNode }) {
  const { user, loading, logout } = useAuth();
  const router = useRouter();
  const pathname = usePathname();

  useEffect(() => {
    if (!loading && !user) router.replace("/login");
  }, [loading, user, router]);

  if (loading || !user) return null;

  const navItem = (href: string, label: string) => (
    <Link
      href={href}
      className={`rounded-lg px-3 py-1.5 text-sm font-medium ${
        pathname === href
          ? "bg-neutral-900 text-white dark:bg-white dark:text-neutral-900"
          : "text-neutral-600 hover:bg-neutral-100 dark:text-neutral-300 dark:hover:bg-neutral-900"
      }`}
    >
      {label}
    </Link>
  );

  return (
    <div className="flex min-h-screen flex-col">
      <header className="flex flex-wrap items-center justify-between gap-y-2 border-b border-neutral-200 px-4 py-3 sm:px-6 dark:border-neutral-800">
        <div className="flex items-center gap-3 sm:gap-6">
          <span className="font-semibold tracking-tight">Ask&amp;Find</span>
          <nav className="flex gap-1">
            {navItem("/dashboard", "Documents")}
            {navItem("/chat", "Chat")}
          </nav>
        </div>
        <div className="flex items-center gap-3 text-sm text-neutral-500">
          <span className="hidden max-w-[160px] truncate sm:inline">{user.email}</span>
          <button onClick={logout} className="font-medium text-neutral-900 underline dark:text-white">
            Log out
          </button>
        </div>
      </header>
      <main className="flex flex-1 flex-col overflow-x-hidden">{children}</main>
    </div>
  );
}
