"use client";

import { Compass, LogIn, LogOut, Search, Settings, SquarePen } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { useSession } from "@/components/session-provider";
import { api } from "@/lib/client/api";
import { clearAllDrafts } from "@/lib/client/drafts";

export function SiteHeader() {
  const s = useSession();
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const logout = async () => {
    setBusy(true);
    try {
      await api("/api/auth/logout", { method: "POST", body: {} });
    } catch {
      /* セッションが既に失効している場合も画面上はログアウト扱い */
    }
    // 下書きには GPA 帯・成績が含まれる。共用端末に残さない
    clearAllDrafts();
    await s.refresh();
    setBusy(false);
    router.push("/");
    router.refresh();
  };
  return (
    <header className="border-b border-border bg-surface">
      <div className="mx-auto flex max-w-5xl flex-wrap items-center justify-between gap-2 px-4 py-3">
        <Link href="/" className="flex items-center gap-2 font-semibold text-ink">
          <Compass className="size-5 text-accent" aria-hidden />
          <span>履修コンパス</span>
          <span className="rounded border border-border px-1.5 py-0.5 text-xs font-normal text-ink-muted">非公式</span>
        </Link>
        <nav aria-label="メインメニュー" className="flex flex-wrap items-center gap-1 text-sm">
          <Link href="/search" className="inline-flex min-h-10 items-center gap-1 rounded-md px-3 hover:bg-surface-muted">
            <Search className="size-4" aria-hidden />
            科目検索
          </Link>
          <Link href="/review/manage" className="inline-flex min-h-10 items-center gap-1 rounded-md px-3 hover:bg-surface-muted">
            <SquarePen className="size-4" aria-hidden />
            投稿の管理
          </Link>
          <Link href="/settings" className="inline-flex min-h-10 items-center gap-1 rounded-md px-3 hover:bg-surface-muted">
            <Settings className="size-4" aria-hidden />
            設定
          </Link>
          {!s.loading &&
            (s.authenticated ? (
              <button
                type="button"
                onClick={logout}
                disabled={busy}
                className="inline-flex min-h-10 items-center gap-1 rounded-md px-3 hover:bg-surface-muted"
              >
                <LogOut className="size-4" aria-hidden />
                ログアウト
              </button>
            ) : (
              <Link href="/auth" className="inline-flex min-h-10 items-center gap-1 rounded-md bg-accent px-3 text-white dark:text-[#0b1626]">
                <LogIn className="size-4" aria-hidden />
                大学メールで認証
              </Link>
            ))}
        </nav>
      </div>
    </header>
  );
}
