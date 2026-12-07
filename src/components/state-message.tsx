import { AlertTriangle, Ban, Clock, Construction, Hourglass, Inbox, Loader2, Lock, ShieldAlert, WifiOff } from "lucide-react";
import Link from "next/link";
import * as React from "react";
import { cn } from "@/lib/utils";

export type UiState =
  | "loading"
  | "empty"
  | "error"
  | "unauthorized"
  | "forbidden"
  | "rate_limited"
  | "insufficient_data"
  | "pending_moderation"
  | "network_error"
  | "maintenance";

const DEFAULTS: Record<UiState, { title: string; body: string; Icon: React.ComponentType<{ className?: string }> }> = {
  loading: { title: "読み込み中です", body: "しばらくお待ちください。", Icon: Loader2 },
  empty: { title: "データがありません", body: "条件を変えてお試しください。", Icon: Inbox },
  error: { title: "エラーが発生しました", body: "時間をおいて再度お試しください。", Icon: AlertTriangle },
  unauthorized: { title: "大学メール認証が必要です", body: "この情報を閲覧するには、大学メールアドレスで認証してください。", Icon: Lock },
  forbidden: { title: "アクセスできません", body: "この操作を行う権限がありません。", Icon: Ban },
  rate_limited: { title: "操作が集中しています", body: "しばらく待ってから再度お試しください。", Icon: Clock },
  insufficient_data: {
    title: "データ不足",
    body: "個人の特定を防ぐため、十分なレビューが集まるまで詳細を表示しません。",
    Icon: ShieldAlert,
  },
  pending_moderation: { title: "審査中です", body: "管理者の確認後に公開されます。", Icon: Hourglass },
  network_error: { title: "通信できませんでした", body: "ネットワーク接続を確認してください。", Icon: WifiOff },
  maintenance: { title: "メンテナンス中です", body: "現在この機能を一時停止しています。", Icon: Construction },
};

export function StateMessage({
  state,
  title,
  children,
  action,
  className,
  compact,
}: {
  state: UiState;
  title?: string;
  children?: React.ReactNode;
  action?: { href: string; label: string } | React.ReactNode;
  className?: string;
  compact?: boolean;
}) {
  const d = DEFAULTS[state];
  const Icon = d.Icon;
  return (
    <div
      role={state === "loading" ? "status" : state === "error" || state === "network_error" ? "alert" : "status"}
      aria-live="polite"
      className={cn(
        "flex flex-col items-center gap-2 rounded-lg border border-dashed border-border bg-surface text-center",
        compact ? "p-4" : "p-8",
        className,
      )}
      data-ui-state={state}
    >
      <Icon className={cn("size-6 text-ink-muted", state === "loading" && "animate-spin")} aria-hidden />
      <p className="font-semibold text-ink">{title ?? d.title}</p>
      <div className="max-w-prose text-sm text-ink-muted">{children ?? d.body}</div>
      {action &&
        (typeof action === "object" && action !== null && "href" in (action as object) ? (
          <Link href={(action as { href: string }).href} className="mt-2 text-sm font-medium text-accent underline underline-offset-4">
            {(action as { label: string }).label}
          </Link>
        ) : (
          <div className="mt-2">{action as React.ReactNode}</div>
        ))}
    </div>
  );
}

/** API エラーコードから UI 状態への対応 */
export function stateFromError(e: { status?: number; code?: string } | null | undefined): UiState {
  if (!e) return "error";
  if (e.code === "NETWORK_ERROR") return "network_error";
  if (e.status === 401) return "unauthorized";
  if (e.status === 403) return "forbidden";
  if (e.status === 429) return "rate_limited";
  if (e.code === "SUBMISSIONS_PAUSED" || e.status === 503) return "maintenance";
  return "error";
}
