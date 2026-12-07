"use client";

import { ShieldCheck } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { StateMessage } from "@/components/state-message";
import { cn } from "@/lib/utils";
import { adminApi, setAdminCsrf } from "./admin-api";

const NAV = [
  { href: "/admin", label: "ダッシュボード" },
  { href: "/admin/reviews", label: "レビュー審査" },
  { href: "/admin/comments", label: "自由記述審査" },
  { href: "/admin/reports", label: "通報" },
  { href: "/admin/rights", label: "削除依頼" },
  { href: "/admin/offerings", label: "開講クラス" },
  { href: "/admin/system", label: "システム" },
  { href: "/admin/actions", label: "監査ログ" },
];

export function AdminShell({ displayName, children }: { displayName: string; children: React.ReactNode }) {
  const [ready, setReady] = useState(false);
  const pathname = usePathname();
  const router = useRouter();
  useEffect(() => {
    adminApi<{ csrfToken: string }>("/api/admin/session")
      .then((s) => {
        setAdminCsrf(s.csrfToken);
        setReady(true);
      })
      .catch(() => router.replace("/admin/login"));
  }, [router]);

  return (
    <div className="flex min-h-screen flex-col bg-surface-muted">
      <header className="bg-[#1f2937] text-white">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-2 px-4 py-2">
          <span className="flex items-center gap-2 font-semibold">
            <ShieldCheck className="size-5" aria-hidden /> 管理コンソール
          </span>
          <span className="flex items-center gap-3 text-sm">
            <span>{displayName}</span>
            <button
              type="button"
              className="rounded border border-white/40 px-2 py-1 hover:bg-white/10"
              onClick={async () => {
                try {
                  await adminApi("/api/admin/auth/logout", { method: "POST", body: {} });
                } finally {
                  setAdminCsrf(null);
                  router.replace("/admin/login");
                }
              }}
            >
              ログアウト
            </button>
          </span>
        </div>
        <nav aria-label="管理メニュー" className="mx-auto flex max-w-6xl flex-wrap gap-1 px-4 pb-2 text-sm">
          {NAV.map((n) => (
            <Link
              key={n.href}
              href={n.href}
              aria-current={pathname === n.href ? "page" : undefined}
              className={cn("rounded px-2 py-1 hover:bg-white/10", pathname === n.href && "bg-white/20")}
            >
              {n.label}
            </Link>
          ))}
        </nav>
      </header>
      <main id="main" className="mx-auto w-full max-w-6xl flex-1 px-4 py-6">
        <p className="mb-4 text-xs text-ink-muted">
          この画面には学生のメールアドレス・IPアドレス・セッション・投稿者単位の情報は表示されません。操作はすべて監査ログに記録されます。
        </p>
        {ready ? children : <StateMessage state="loading" />}
      </main>
    </div>
  );
}
