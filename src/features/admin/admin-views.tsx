"use client";

import { useCallback, useEffect, useState } from "react";
import { StateMessage, stateFromError } from "@/components/state-message";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardTitle } from "@/components/ui/card";
import { Input, Label, Select } from "@/components/ui/input";
import { formatOfferingLabel } from "@/features/courses/format";
import {
  CHANGE_FLAG_LABELS,
  CLASS_FORMAT_LABELS,
  COMMENT_STATUS_LABELS,
  METADATA_STATUS_LABELS,
  REPORT_REASON_LABELS,
  REVIEW_STATUS_LABELS,
  labelOf,
} from "@/features/reviews/labels";
import type { ApiError } from "@/lib/client/api";
import { ADMIN_REASON_LABELS, adminApi } from "./admin-api";

function useLoad<T>(path: string) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const reload = useCallback(() => {
    setError(null);
    adminApi<T>(path)
      .then(setData)
      .catch((e: ApiError) => setError(e));
  }, [path]);
  // eslint-disable-next-line react-hooks/set-state-in-effect -- 外部状態（ネットワーク・localStorage・セッション）との同期
  useEffect(reload, [reload]);
  return { data, error, reload };
}

function Loading({ error }: { error: ApiError | null }) {
  return error ? <StateMessage state={stateFromError(error)}>{error.message}</StateMessage> : <StateMessage state="loading" />;
}

function ReasonSelect({ id, value, onChange }: { id: string; value: string; onChange: (v: string) => void }) {
  return (
    <Select id={id} value={value} onChange={(e) => onChange(e.target.value)} className="w-56">
      {Object.entries(ADMIN_REASON_LABELS).map(([k, l]) => (
        <option key={k} value={k}>{l}</option>
      ))}
    </Select>
  );
}

function Pager({ page, total, size, onPage }: { page: number; total: number; size: number; onPage: (p: number) => void }) {
  const pages = Math.max(1, Math.ceil(total / size));
  if (pages <= 1) return null;
  return (
    <div className="flex items-center gap-2 text-sm">
      <Button variant="outline" size="sm" disabled={page <= 1} onClick={() => onPage(page - 1)}>前へ</Button>
      <span>{page} / {pages}</span>
      <Button variant="outline" size="sm" disabled={page >= pages} onClick={() => onPage(page + 1)}>次へ</Button>
    </div>
  );
}

/* ---------- ダッシュボード ---------- */

interface Dash {
  pendingReviews: number;
  pendingComments: number;
  openReports: number;
  openRightsRequests: number;
  personalInfoReportsToday: number;
  autoHideCapExceeded: number;
  flagCounts: { flagType: string; count: number }[];
  submissionConcentration: { offeringId: string; label: string; count: number }[];
  lastStatisticsRun: unknown;
  lastRetentionRun: unknown;
  submissionsPaused: boolean;
}

export function AdminDashboard() {
  const { data, error } = useLoad<Dash>("/api/admin/moderation?kind=dashboard");
  if (!data) return <Loading error={error} />;
  const tiles = [
    { label: "審査待ちレビュー", value: data.pendingReviews },
    { label: "審査待ち自由記述", value: data.pendingComments },
    { label: "未対応の通報", value: data.openReports },
    { label: "未完了の削除依頼", value: data.openRightsRequests },
  ];
  return (
    <div className="space-y-4">
      <h1 className="text-xl font-bold">ダッシュボード</h1>
      {data.submissionsPaused && <Alert variant="warn">レビュー投稿を停止中です（システム画面で再開できます）。</Alert>}
      {data.autoHideCapExceeded > 0 && (
        <Alert variant="warn">
          個人情報の通報による自由記述の即時非表示が上限（1 時間あたり）に達したため、{data.autoHideCapExceeded} 件を非表示にせず審査待ちにしています。
          通報キューで内容を確認し、必要なら自由記述を非公開にしてください。
        </Alert>
      )}
      {data.personalInfoReportsToday >= 10 && (
        <Alert variant="warn">本日の個人情報の通報が {data.personalInfoReportsToday} 件あります。通報の悪用（大量の非表示化）の可能性も含めて確認してください。</Alert>
      )}
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        {tiles.map((t) => (
          <Card key={t.label}>
            <p className="text-xs text-ink-muted">{t.label}</p>
            <p className="text-2xl font-semibold tabular-nums">{t.value}</p>
          </Card>
        ))}
      </div>
      <div className="grid gap-3 md:grid-cols-2">
        <Card>
          <CardTitle>未解決のフラグ（種類別）</CardTitle>
          <table className="mt-2 w-full text-sm">
            <tbody>
              {data.flagCounts.length === 0 && <tr><td className="text-ink-muted">なし</td></tr>}
              {data.flagCounts.map((f) => (
                <tr key={f.flagType} className="border-t border-border"><td className="py-1">{f.flagType}</td><td className="text-right tabular-nums">{f.count}</td></tr>
              ))}
            </tbody>
          </table>
        </Card>
        <Card>
          <CardTitle>直近7日間の投稿集中（開講クラス別）</CardTitle>
          <table className="mt-2 w-full text-sm">
            <tbody>
              {data.submissionConcentration.length === 0 && <tr><td className="text-ink-muted">なし</td></tr>}
              {data.submissionConcentration.map((c) => (
                <tr key={c.offeringId} className="border-t border-border"><td className="py-1">{c.label}</td><td className="text-right tabular-nums">{c.count}</td></tr>
              ))}
            </tbody>
          </table>
        </Card>
      </div>
      <Card className="text-sm">
        <CardTitle>ジョブ実行状況</CardTitle>
        <p className="mt-2">統計スナップショット：<code className="text-xs break-all">{JSON.stringify(data.lastStatisticsRun) ?? "未実行"}</code></p>
        <p>保持期間処理：<code className="text-xs break-all">{JSON.stringify(data.lastRetentionRun) ?? "未実行"}</code></p>
      </Card>
    </div>
  );
}

/* ---------- レビュー・自由記述の審査 ---------- */

interface QueueItem {
  id: string;
  course: string;
  offering: { id: string; academicYear: number; semester: string; sectionCode: string };
  status: string;
  commentStatus: string | null;
  comment: string | null;
  qualityScore: number;
  scoringVersion: string;
  createdDate: string;
  perceivedDifficulty: number | null;
  workloadRating: number | null;
  observedFormat: string;
  flags: { id: string; flagType: string; severity: string; reasonCode: string; penalty: number; detectorVersion: string }[];
  reports: { id: string; reason: string; description: string | null }[];
  commentModeration: {
    decision: string;
    source: string;
    categories: string[];
    severity: string;
    model: string | null;
    promptVersion: string;
    policyVersion: string;
    humanReviewRequested: boolean;
    adminVerdict: string | null;
  } | null;
}

const MOD_DECISIONS = ["ALLOW", "REQUEST_REVISION", "HUMAN_REVIEW", "BLOCK"] as const;
const MOD_DECISION_LABELS: Record<string, string> = { ALLOW: "問題なし", REQUEST_REVISION: "修正依頼", HUMAN_REVIEW: "要確認", BLOCK: "投稿不可" };
const MOD_SOURCE_LABELS: Record<string, string> = { LLM: "ローカルLLM", RULES: "機械検出", UNAVAILABLE: "LLM停止中（未確認）", DISABLED: "LLM無効（未確認）" };

/** 自動確認の結果と、判定の訂正（誤判定統計用。学習には使わない） */
function ModerationInfo({ reviewId, m }: { reviewId: string; m: NonNullable<QueueItem["commentModeration"]> }) {
  const [verdict, setVerdict] = useState(m.adminVerdict);
  const [wrongOpen, setWrongOpen] = useState(false);
  const [decision, setDecision] = useState<string>("ALLOW");
  const [err, setErr] = useState<string | null>(null);
  const send = async (body: Record<string, unknown>) => {
    setErr(null);
    try {
      await adminApi(`/api/admin/moderation/${reviewId}/llm-feedback`, { method: "POST", body });
      setVerdict(body.verdict as string);
      setWrongOpen(false);
    } catch (e) {
      setErr((e as ApiError).message);
    }
  };
  return (
    <div className="space-y-1 rounded border border-border p-2 text-xs">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-medium">自動確認</span>
        <Badge variant={m.decision === "ALLOW" ? "default" : "warn"}>{MOD_DECISION_LABELS[m.decision] ?? m.decision}</Badge>
        <span className="text-ink-muted">{MOD_SOURCE_LABELS[m.source] ?? m.source}</span>
        {m.categories.map((c) => <Badge key={c}>{c}</Badge>)}
        {m.humanReviewRequested && <Badge variant="warn">投稿者が管理者確認を依頼</Badge>}
        <span className="text-ink-muted">{m.model ?? "—"} / {m.promptVersion} / {m.policyVersion}</span>
      </div>
      {m.source === "LLM" && (
        <div className="flex flex-wrap items-center gap-2">
          {verdict ? (
            <span className="text-ink-muted">訂正記録：{verdict === "CORRECT" ? "判定は妥当" : "誤判定"}</span>
          ) : (
            <>
              <Button size="sm" variant="outline" onClick={() => void send({ verdict: "CORRECT" })}>判定は妥当</Button>
              <Button size="sm" variant="outline" onClick={() => setWrongOpen((x) => !x)}>誤判定として記録</Button>
            </>
          )}
          {wrongOpen && (
            <>
              <Label htmlFor={`mod-dec-${reviewId}`} className="sr-only">正しい判定</Label>
              <Select id={`mod-dec-${reviewId}`} value={decision} onChange={(e) => setDecision(e.target.value)}>
                {MOD_DECISIONS.map((d) => <option key={d} value={d}>{MOD_DECISION_LABELS[d]}</option>)}
              </Select>
              <Button size="sm" onClick={() => void send({ verdict: "WRONG", decision })}>記録</Button>
            </>
          )}
        </div>
      )}
      {err && <p className="text-danger">{err}</p>}
    </div>
  );
}

const REVIEW_ACTIONS = [
  { action: "APPROVE_REVIEW", label: "公開", variant: "default" },
  { action: "HIDE_REVIEW", label: "非表示", variant: "outline" },
  { action: "REJECT_REVIEW", label: "却下", variant: "outline" },
  { action: "DISMISS_FLAGS", label: "フラグ解除", variant: "outline" },
  { action: "DELETE_REVIEW", label: "削除", variant: "destructive" },
] as const;
const COMMENT_ACTIONS = [
  { action: "APPROVE_COMMENT", label: "記述を承認", variant: "default" },
  { action: "REJECT_COMMENT", label: "記述を却下", variant: "outline" },
] as const;

export function ReviewQueue({ kind }: { kind: "reviews" | "comments" }) {
  const [page, setPage] = useState(1);
  const { data, error, reload } = useLoad<{ total: number; page: number; items: QueueItem[] }>(`/api/admin/moderation?kind=${kind}&page=${page}`);
  if (!data) return <Loading error={error} />;
  return (
    <div className="space-y-4">
      <h1 className="text-xl font-bold">{kind === "reviews" ? "レビュー審査" : "自由記述審査"}（{data.total}件）</h1>
      {data.items.length === 0 && <StateMessage state="empty" title="審査待ちはありません" />}
      {data.items.map((r) => <QueueCard key={r.id} item={r} kind={kind} onDone={reload} />)}
      <Pager page={page} total={data.total} size={20} onPage={setPage} />
    </div>
  );
}

function QueueCard({ item, kind, onDone }: { item: QueueItem; kind: "reviews" | "comments"; onDone: () => void }) {
  const [reason, setReason] = useState("POLICY_COMPLIANT");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const act = async (action: string) => {
    if (action === "DELETE_REVIEW" && !window.confirm("このレビューを物理削除します。元に戻せません。")) return;
    setBusy(true);
    setErr(null);
    try {
      await adminApi(`/api/admin/moderation/${item.id}`, { method: "POST", body: { action, reasonCode: reason, note: note || null } });
      onDone();
    } catch (e) {
      setErr((e as ApiError).message);
    } finally {
      setBusy(false);
    }
  };
  const actions = kind === "comments" ? [...COMMENT_ACTIONS, REVIEW_ACTIONS[1], REVIEW_ACTIONS[4]] : [...REVIEW_ACTIONS, ...(item.comment ? COMMENT_ACTIONS : [])];
  return (
    <Card className="space-y-2">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <span className="font-semibold">{item.course}</span>
        <span className="text-ink-muted">{formatOfferingLabel(item.offering)}</span>
        <Badge>{labelOf(REVIEW_STATUS_LABELS, item.status)}</Badge>
        {item.commentStatus && <Badge>記述：{labelOf(COMMENT_STATUS_LABELS, item.commentStatus)}</Badge>}
        <span className="text-ink-muted">品質スコア {item.qualityScore}（{item.scoringVersion}）</span>
        <span className="text-ink-muted">投稿日 {item.createdDate}</span>
      </div>
      <p className="text-sm text-ink-muted">
        難易度 {item.perceivedDifficulty ?? "—"} ／ 負担 {item.workloadRating ?? "—"} ／ 形式 {labelOf(CLASS_FORMAT_LABELS, item.observedFormat)}
      </p>
      {item.comment && <blockquote className="whitespace-pre-wrap break-words rounded border-l-4 border-border bg-surface-muted p-2 text-sm">{item.comment}</blockquote>}
      {item.commentModeration && <ModerationInfo reviewId={item.id} m={item.commentModeration} />}
      {item.flags.length > 0 && (
        <ul className="flex flex-wrap gap-1 text-xs">
          {item.flags.map((f) => (
            <li key={f.id}><Badge variant={f.severity === "CRITICAL" || f.severity === "HIGH" ? "danger" : "warn"}>{f.flagType}:{f.reasonCode} −{f.penalty}</Badge></li>
          ))}
        </ul>
      )}
      {item.reports.length > 0 && (
        <ul className="list-disc pl-5 text-sm">
          {item.reports.map((r) => <li key={r.id}>通報：{labelOf(REPORT_REASON_LABELS, r.reason)}{r.description ? `「${r.description}」` : ""}</li>)}
        </ul>
      )}
      <div className="flex flex-wrap items-end gap-2">
        <div className="space-y-1">
          <Label htmlFor={`reason-${item.id}`}>理由コード</Label>
          <ReasonSelect id={`reason-${item.id}`} value={reason} onChange={setReason} />
        </div>
        <div className="min-w-48 flex-1 space-y-1">
          <Label htmlFor={`note-${item.id}`}>メモ（任意・個人情報を書かない）</Label>
          <Input id={`note-${item.id}`} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />
        </div>
      </div>
      <div className="flex flex-wrap gap-2">
        {actions.map((a) => (
          <Button key={a.action} size="sm" variant={a.variant} disabled={busy} onClick={() => void act(a.action)}>{a.label}</Button>
        ))}
      </div>
      {err && <Alert variant="danger">{err}</Alert>}
    </Card>
  );
}

/* ---------- 通報 ---------- */

interface ReportItem {
  id: string;
  reason: string;
  description: string | null;
  createdDate: string;
  course: string;
  offeringId: string;
  review: { id: string; status: string; comment: string | null; commentStatus: string | null } | null;
}

export function ReportQueue() {
  const [page, setPage] = useState(1);
  const { data, error, reload } = useLoad<{ total: number; items: ReportItem[] }>(`/api/admin/moderation?kind=reports&page=${page}`);
  if (!data) return <Loading error={error} />;
  return (
    <div className="space-y-4">
      <h1 className="text-xl font-bold">通報（{data.total}件）</h1>
      {data.items.length === 0 && <StateMessage state="empty" title="未対応の通報はありません" />}
      {data.items.map((r) => <ReportCard key={r.id} item={r} onDone={reload} />)}
      <Pager page={page} total={data.total} size={20} onPage={setPage} />
    </div>
  );
}

function ReportCard({ item, onDone }: { item: ReportItem; onDone: () => void }) {
  const [reason, setReason] = useState("POLICY_COMPLIANT");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const resolve = async (action: "DISMISS" | "ACTION_TAKEN") => {
    setBusy(true);
    try {
      await adminApi(`/api/admin/reports/${item.id}`, { method: "POST", body: { action, reasonCode: reason } });
      onDone();
    } catch (e) {
      setErr((e as ApiError).message);
    } finally {
      setBusy(false);
    }
  };
  const hide = async () => {
    if (!item.review) return;
    setBusy(true);
    try {
      await adminApi(`/api/admin/moderation/${item.review.id}`, { method: "POST", body: { action: "HIDE_REVIEW", reasonCode: reason } });
      await adminApi(`/api/admin/reports/${item.id}`, { method: "POST", body: { action: "ACTION_TAKEN", reasonCode: reason } });
      onDone();
    } catch (e) {
      setErr((e as ApiError).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card className="space-y-2">
      <div className="flex flex-wrap gap-2 text-sm">
        <Badge variant="warn">{labelOf(REPORT_REASON_LABELS, item.reason)}</Badge>
        <span className="font-semibold">{item.course}</span>
        <span className="text-ink-muted">{item.createdDate}</span>
        <span className="text-ink-muted">{item.review ? "レビューへの通報" : "開講クラス情報への通報"}</span>
      </div>
      {item.description && <p className="text-sm">通報内容：{item.description}</p>}
      {item.review?.comment && (
        <blockquote className="whitespace-pre-wrap break-words rounded border-l-4 border-border bg-surface-muted p-2 text-sm">{item.review.comment}</blockquote>
      )}
      <div className="flex flex-wrap items-end gap-2">
        <div className="space-y-1">
          <Label htmlFor={`rr-${item.id}`}>理由コード</Label>
          <ReasonSelect id={`rr-${item.id}`} value={reason} onChange={setReason} />
        </div>
        {item.review && <Button size="sm" variant="destructive" disabled={busy} onClick={() => void hide()}>レビューを非表示にして対応済み</Button>}
        <Button size="sm" variant="outline" disabled={busy} onClick={() => void resolve("ACTION_TAKEN")}>対応済み</Button>
        <Button size="sm" variant="outline" disabled={busy} onClick={() => void resolve("DISMISS")}>却下</Button>
      </div>
      {err && <Alert variant="danger">{err}</Alert>}
    </Card>
  );
}

/* ---------- 開講クラス・メタデータ ---------- */

interface OfferingRow {
  id: string;
  course: string;
  academicYear: number;
  semester: string;
  sectionCode: string;
  metadataStatus: string;
  metadataVersion: number;
  officialFormat: string | null;
  gradeReleaseDate: string | null;
  syllabusUrl: string | null;
  changeFlags: string[];
  excludeFromCrossYear: boolean;
  reviewCount: number;
}

export function OfferingAdmin() {
  const [q, setQ] = useState("");
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(1);
  const { data, error, reload } = useLoad<{ total: number; items: OfferingRow[] }>(`/api/admin/offerings?q=${encodeURIComponent(query)}&page=${page}`);
  return (
    <div className="space-y-4">
      <h1 className="text-xl font-bold">開講クラス・メタデータ</h1>
      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          setPage(1);
          setQuery(q);
        }}
      >
        <Input aria-label="科目コード・科目名" placeholder="科目コード・科目名" value={q} onChange={(e) => setQ(e.target.value)} className="max-w-sm" />
        <Button type="submit">検索</Button>
      </form>
      {!data ? <Loading error={error} /> : (
        <>
          {data.items.length === 0 && <StateMessage state="empty" />}
          {data.items.map((o) => <OfferingEditor key={`${o.id}:${o.metadataVersion}`} row={o} onSaved={reload} />)}
          <Pager page={page} total={data.total} size={30} onPage={setPage} />
        </>
      )}
    </div>
  );
}

function OfferingEditor({ row, onSaved }: { row: OfferingRow; onSaved: () => void }) {
  const [open, setOpen] = useState(false);
  const [f, setF] = useState({
    metadataStatus: row.metadataStatus,
    officialFormat: row.officialFormat ?? "",
    gradeReleaseDate: row.gradeReleaseDate ?? "",
    syllabusUrl: row.syllabusUrl ?? "",
    changeFlags: row.changeFlags,
    excludeFromCrossYear: row.excludeFromCrossYear,
    reasonCode: "OTHER",
  });
  const [msg, setMsg] = useState<{ v: "ok" | "danger"; t: string } | null>(null);
  const save = async () => {
    try {
      await adminApi(`/api/admin/offerings/${row.id}`, {
        method: "PATCH",
        body: {
          metadataStatus: f.metadataStatus,
          officialFormat: f.officialFormat || null,
          gradeReleaseDate: f.gradeReleaseDate || null,
          syllabusUrl: f.syllabusUrl || null,
          changeFlags: f.changeFlags,
          excludeFromCrossYear: f.excludeFromCrossYear,
          reasonCode: f.reasonCode,
        },
      });
      setMsg({ v: "ok", t: "保存しました。統計は次回の再計算で反映されます。" });
      onSaved();
    } catch (e) {
      setMsg({ v: "danger", t: (e as ApiError).message });
    }
  };
  const recompute = async () => {
    try {
      await adminApi("/api/admin/system", { method: "POST", body: { action: "recompute_offering", offeringId: row.id } });
      setMsg({ v: "ok", t: "このクラスの統計を再計算しました。" });
    } catch (e) {
      setMsg({ v: "danger", t: (e as ApiError).message });
    }
  };
  return (
    <Card className="space-y-2 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-semibold">{row.course}</span>
        <span className="text-ink-muted">{formatOfferingLabel(row)}</span>
        <Badge>{labelOf(METADATA_STATUS_LABELS, row.metadataStatus)}</Badge>
        <span className="text-ink-muted">v{row.metadataVersion} ／ レビュー {row.reviewCount}件</span>
        <Button size="sm" variant="outline" onClick={() => setOpen((v) => !v)} aria-expanded={open}>{open ? "閉じる" : "編集"}</Button>
      </div>
      {open && (
        <div className="grid gap-3 md:grid-cols-2">
          <div className="space-y-1">
            <Label htmlFor={`ms-${row.id}`}>メタデータ状態</Label>
            <Select id={`ms-${row.id}`} value={f.metadataStatus} onChange={(e) => setF({ ...f, metadataStatus: e.target.value })}>
              {Object.entries(METADATA_STATUS_LABELS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
            </Select>
          </div>
          <div className="space-y-1">
            <Label htmlFor={`of-${row.id}`}>公式の授業形式</Label>
            <Select id={`of-${row.id}`} value={f.officialFormat} onChange={(e) => setF({ ...f, officialFormat: e.target.value })}>
              <option value="">未設定</option>
              {Object.entries(CLASS_FORMAT_LABELS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
            </Select>
          </div>
          <div className="space-y-1">
            <Label htmlFor={`gr-${row.id}`}>成績公開日</Label>
            <Input id={`gr-${row.id}`} type="date" value={f.gradeReleaseDate} onChange={(e) => setF({ ...f, gradeReleaseDate: e.target.value })} />
          </div>
          <div className="space-y-1">
            <Label htmlFor={`su-${row.id}`}>公式シラバスURL（https://syllabus.sic.shibaura-it.ac.jp のみ）</Label>
            <Input id={`su-${row.id}`} type="url" value={f.syllabusUrl} onChange={(e) => setF({ ...f, syllabusUrl: e.target.value })} />
          </div>
          <fieldset className="space-y-1">
            <legend className="text-sm font-medium">年度間の変更（最大3つ）</legend>
            {Object.entries(CHANGE_FLAG_LABELS).map(([k, l]) => (
              <label key={k} className="flex items-center gap-2">
                <input
                  type="checkbox"
                  className="size-4"
                  checked={f.changeFlags.includes(k)}
                  onChange={(e) => setF({ ...f, changeFlags: e.target.checked ? [...f.changeFlags, k] : f.changeFlags.filter((x) => x !== k) })}
                />
                {l}
              </label>
            ))}
            <label className="flex items-center gap-2">
              <input type="checkbox" className="size-4" checked={f.excludeFromCrossYear} onChange={(e) => setF({ ...f, excludeFromCrossYear: e.target.checked })} />
              年度横断の集計から除外する
            </label>
          </fieldset>
          <div className="space-y-1">
            <Label htmlFor={`rc-${row.id}`}>理由コード</Label>
            <ReasonSelect id={`rc-${row.id}`} value={f.reasonCode} onChange={(v) => setF({ ...f, reasonCode: v })} />
          </div>
          <div className="flex items-end gap-2">
            <Button onClick={() => void save()}>保存</Button>
            <Button variant="outline" onClick={() => void recompute()}>統計を再計算</Button>
          </div>
        </div>
      )}
      {msg && <Alert variant={msg.v}>{msg.t}</Alert>}
    </Card>
  );
}

/* ---------- システム ---------- */

export function SystemPanel() {
  const { data, error, reload } = useLoad<Dash>("/api/admin/moderation?kind=dashboard");
  const [reason, setReason] = useState("OTHER");
  const [msg, setMsg] = useState<{ v: "ok" | "danger"; t: string } | null>(null);
  const [busy, setBusy] = useState(false);
  if (!data) return <Loading error={error} />;
  const run = async (body: Record<string, unknown>, done: string) => {
    setBusy(true);
    setMsg(null);
    try {
      const r = await adminApi<unknown>("/api/admin/system", { method: "POST", body });
      setMsg({ v: "ok", t: `${done}：${JSON.stringify(r)}` });
      reload();
    } catch (e) {
      setMsg({ v: "danger", t: (e as ApiError).message });
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="space-y-4">
      <h1 className="text-xl font-bold">システム</h1>
      {msg && <Alert variant={msg.v}>{msg.t}</Alert>}
      <Card className="space-y-2">
        <CardTitle>レビュー投稿の受付</CardTitle>
        <p className="text-sm">現在：{data.submissionsPaused ? "停止中" : "受付中"}</p>
        <div className="flex flex-wrap items-end gap-2">
          <div className="space-y-1">
            <Label htmlFor="sys-reason">理由コード</Label>
            <ReasonSelect id="sys-reason" value={reason} onChange={setReason} />
          </div>
          {data.submissionsPaused ? (
            <Button disabled={busy} onClick={() => void run({ action: "resume", reasonCode: reason }, "再開しました")}>投稿を再開</Button>
          ) : (
            <Button variant="destructive" disabled={busy} onClick={() => window.confirm("全体の投稿受付を停止します。") && void run({ action: "pause", reasonCode: reason }, "停止しました")}>
              投稿を緊急停止
            </Button>
          )}
        </div>
      </Card>
      <LlmModerationPanel reason={reason} busy={busy} run={run} />
      <Card className="space-y-2">
        <CardTitle>ジョブ</CardTitle>
        <p className="text-sm text-ink-muted">通常はワーカーが自動実行します（統計：毎週月曜、保持期間処理：毎日）。</p>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" disabled={busy} onClick={() => window.confirm("全開講クラスの統計を再計算し、公開スナップショットを更新します。") && void run({ action: "recompute_all" }, "統計を再計算しました")}>
            統計スナップショットを今すぐ更新
          </Button>
          <Button variant="outline" disabled={busy} onClick={() => void run({ action: "run_retention" }, "保持期間処理を実行しました")}>保持期間処理を実行</Button>
        </div>
      </Card>
    </div>
  );
}

/* ---------- LLM 自由記述確認 ---------- */

interface LlmOverview {
  status: {
    provider: string;
    configured: boolean;
    enabled: boolean;
    healthy: boolean | null;
    model: { name: string; revision: string; quantization: string; sha256: string } | null;
    versions: Record<string, string>;
    breaker: { state: string; consecutiveFailures: number } | null;
    queue: { active: number; waiting: number; maxConcurrency: number; maxQueue: number } | null;
  };
  daily: { date: string; counts: Record<string, number> }[];
  counts: { bySource: Record<string, number>; pendingByDecision: Record<string, number>; unauditedPending: number; humanReviewRequested: number };
  misjudgment: {
    confusion: { autoDecision: string; adminOutcome: string; count: number }[];
    flaggedButApprovedRate: number | null;
    allowedButRejectedRate: number | null;
    explicitFeedback: { decision: string; verdict: string; count: number }[];
    note: string;
  };
}

const pctText = (x: number | null) => (x === null ? "—" : `${(x * 100).toFixed(1)}%`);

function LlmModerationPanel({ reason, busy, run }: { reason: string; busy: boolean; run: (body: Record<string, unknown>, done: string) => Promise<void> }) {
  const { data, error, reload } = useLoad<LlmOverview>("/api/admin/moderation?kind=llm");
  if (!data) return <Loading error={error} />;
  const s = data.status;
  const sum = (k: string) => data.daily.reduce((acc, d) => acc + (d.counts[k] ?? 0), 0);
  return (
    <Card className="space-y-3">
      <CardTitle>自由記述の自動確認（ローカルLLM）</CardTitle>
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
        <dt className="text-ink-muted">状態</dt>
        <dd>
          {!s.configured ? "未設定（全件を管理者確認）" : s.enabled ? "有効" : "停止中（全件を管理者確認）"}
          {s.configured && ` ／ 推論サーバー：${s.healthy === null ? "未確認" : s.healthy ? "応答あり" : "応答なし"} ／ 遮断器：${s.breaker?.state ?? "—"}`}
        </dd>
        <dt className="text-ink-muted">モデル</dt>
        <dd className="break-all">{s.model ? `${s.model.name} ${s.model.revision} ${s.model.quantization} ${s.model.sha256 ? s.model.sha256.slice(0, 12) : ""}` : "—"}</dd>
        <dt className="text-ink-muted">バージョン</dt>
        <dd className="break-all">{Object.values(s.versions).join(" / ")}</dd>
        <dt className="text-ink-muted">キュー</dt>
        <dd>{s.queue ? `実行中 ${s.queue.active} ／ 待機 ${s.queue.waiting}（上限 ${s.queue.maxConcurrency} 並列・${s.queue.maxQueue} 待機）` : "—"}</dd>
        <dt className="text-ink-muted">直近14日</dt>
        <dd>
          確認 {sum("total")} 件 ／ 修正依頼 {sum("decision:REQUEST_REVISION")} ／ 要確認 {sum("decision:HUMAN_REVIEW")} ／ 投稿不可 {sum("decision:BLOCK")} ／ 修正案の採用 {sum("choice:APPLIED_SUGGESTION")} ／ 管理者確認の依頼 {sum("choice:REQUESTED_HUMAN_REVIEW")}
        </dd>
        <dt className="text-ink-muted">未確認で保留</dt>
        <dd>{data.counts.unauditedPending} 件（LLM 停止・無効の間に投稿された自由記述）</dd>
        <dt className="text-ink-muted">誤判定の目安</dt>
        <dd>
          問題ありとされたが承認 {pctText(data.misjudgment.flaggedButApprovedRate)} ／ 問題なしとされたが却下 {pctText(data.misjudgment.allowedButRejectedRate)}
          <span className="block text-xs text-ink-muted">{data.misjudgment.note}</span>
        </dd>
      </dl>
      {s.configured && (
        <div className="flex flex-wrap gap-2">
          {s.enabled ? (
            <Button
              variant="destructive"
              disabled={busy}
              onClick={() => window.confirm("LLM による自由記述確認を停止します。停止中の自由記述はすべて管理者確認になります。") && void run({ action: "llm_moderation_disable", reasonCode: reason }, "停止しました").then(reload)}
            >
              LLM 確認を停止
            </Button>
          ) : (
            <Button disabled={busy} onClick={() => void run({ action: "llm_moderation_enable", reasonCode: reason }, "再開しました").then(reload)}>LLM 確認を再開</Button>
          )}
        </div>
      )}
    </Card>
  );
}

/* ---------- 監査ログ ---------- */

interface ActionRow { id: string; admin: string; targetType: string; targetId: string; action: string; reasonCode: string; note: string | null; createdAt: string }

export function ActionLog() {
  const [page, setPage] = useState(1);
  const { data, error } = useLoad<{ items: ActionRow[] }>(`/api/admin/moderation?kind=actions&page=${page}`);
  if (!data) return <Loading error={error} />;
  return (
    <div className="space-y-4">
      <h1 className="text-xl font-bold">監査ログ</h1>
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="text-left text-ink-muted"><th className="p-1">日時</th><th>管理者</th><th>対象</th><th>操作</th><th>理由</th><th>メモ</th></tr>
          </thead>
          <tbody>
            {data.items.map((a) => (
              <tr key={a.id} className="border-t border-border">
                <td className="p-1 whitespace-nowrap">{new Date(a.createdAt).toLocaleString("ja-JP", { timeZone: "Asia/Tokyo" })}</td>
                <td>{a.admin}</td>
                <td className="font-mono text-xs">{a.targetType}:{a.targetId.slice(0, 8)}</td>
                <td>{a.action}</td>
                <td>{labelOf(ADMIN_REASON_LABELS, a.reasonCode)}</td>
                <td className="break-words">{a.note}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="flex gap-2">
        <Button size="sm" variant="outline" disabled={page <= 1} onClick={() => setPage(page - 1)}>新しい順へ</Button>
        <Button size="sm" variant="outline" disabled={data.items.length < 50} onClick={() => setPage(page + 1)}>さらに古いもの</Button>
      </div>
    </div>
  );
}

/* ---------- 権利侵害・削除依頼 ---------- */

interface RightsRow { id: string; contactName: string; contactEmail: string; relationship: string; targetUrl: string | null; description: string; status: string; createdDate: string; purgeAfter: string }

export function RightsQueue() {
  const { data, error, reload } = useLoad<{ items: RightsRow[] }>("/api/admin/moderation?kind=rights");
  const [reason, setReason] = useState("RIGHTS_REQUEST");
  if (!data) return <Loading error={error} />;
  return (
    <div className="space-y-4">
      <h1 className="text-xl font-bold">権利侵害・削除依頼</h1>
      <Alert>依頼者の連絡先は回答目的でのみ利用し、外部に転記しないでください。対応完了から90日後に自動削除されます。</Alert>
      {data.items.length === 0 && <StateMessage state="empty" title="未完了の依頼はありません" />}
      <div className="space-y-1">
        <Label htmlFor="rights-reason">完了時の理由コード</Label>
        <ReasonSelect id="rights-reason" value={reason} onChange={setReason} />
      </div>
      {data.items.map((r) => (
        <Card key={r.id} className="space-y-1 text-sm">
          <p><span className="font-semibold">{r.contactName}</span>（{r.relationship}）／ {r.contactEmail} ／ 受付 {r.createdDate}</p>
          {r.targetUrl && <p>対象：<code>{r.targetUrl}</code></p>}
          <p className="whitespace-pre-wrap break-words">{r.description}</p>
          <Button
            size="sm"
            variant="outline"
            onClick={async () => {
              await adminApi(`/api/admin/rights/${r.id}`, { method: "POST", body: { reasonCode: reason } });
              reload();
            }}
          >
            対応完了にする
          </Button>
        </Card>
      ))}
    </div>
  );
}
