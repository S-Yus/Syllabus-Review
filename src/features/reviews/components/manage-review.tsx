"use client";

import { Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import { StateMessage } from "@/components/state-message";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input, Label, Select } from "@/components/ui/input";
import { formatOfferingLabel } from "@/features/courses/format";
import { COMMENT_STATUS_LABELS, REVIEW_STATUS_LABELS, labelOf } from "@/features/reviews/labels";
import type { ReviewFields } from "@/features/reviews/schema";
import type { ApiError} from "@/lib/client/api";
import { api } from "@/lib/client/api";
import { MANAGEMENT_STORE_KEY, ReviewForm } from "./review-form";

interface StatusResponse {
  review: Partial<ReviewFields> & {
    id: string;
    offeringId: string;
    courseId: string;
    courseName: string;
    courseCode: string;
    gradingScheme: string;
    academicYear: number;
    semester: string;
    sectionCode: string;
    status: string;
    commentStatus: string | null;
    editVersion: number;
    createdDate: string;
    updatedDate: string;
  };
  pendingReasons: string[];
}

interface Stored {
  reviewId: string;
  managementSecret: string;
  label: string;
}

export function ManageReview() {
  const [reviewId, setReviewId] = useState("");
  const [secret, setSecret] = useState("");
  const [stored, setStored] = useState<Stored[]>([]);
  const [status, setStatus] = useState<StatusResponse | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    try {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- 外部状態（ネットワーク・localStorage・セッション）との同期
      setStored(JSON.parse(localStorage.getItem(MANAGEMENT_STORE_KEY) ?? "[]") as Stored[]);
    } catch {
      setStored([]);
    }
  }, []);

  const load = async (id = reviewId, s = secret) => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      setStatus(await api<StatusResponse>(`/api/reviews/${encodeURIComponent(id.trim())}/manage-status`, { method: "POST", body: { managementSecret: s.trim() } }));
    } catch (e) {
      setStatus(null);
      setError(e as ApiError);
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    if (!status || !window.confirm("このレビューを削除します。元に戻せません。よろしいですか？")) return;
    setBusy(true);
    try {
      await api(`/api/reviews/${status.review.id}`, { method: "DELETE", body: { managementSecret: secret.trim() } });
      const next = stored.filter((x) => x.reviewId !== status.review.id);
      localStorage.setItem(MANAGEMENT_STORE_KEY, JSON.stringify(next));
      setStored(next);
      setStatus(null);
      setNotice("レビューを削除しました。公開画面と集計から直ちに除外されます。");
    } catch (e) {
      setError(e as ApiError);
    } finally {
      setBusy(false);
    }
  };

  if (status && editing) {
    const r = status.review;
    return (
      <ReviewForm
        mode="edit"
        initial={r}
        editAuth={{ reviewId: r.id, managementSecret: secret.trim(), editVersion: r.editVersion }}
        context={{
          offeringId: r.offeringId,
          courseId: r.courseId,
          courseName: r.courseName,
          courseCode: r.courseCode,
          offeringLabel: formatOfferingLabel({ academicYear: r.academicYear, semester: r.semester, sectionCode: r.sectionCode }),
          instructors: "—",
          schedule: "—",
          gradingScheme: r.gradingScheme,
        }}
        onEdited={() => {
          setEditing(false);
          void load(r.id, secret);
          setNotice("変更を保存しました。");
        }}
      />
    );
  }

  return (
    <div className="space-y-4">
      {notice && <Alert variant="ok">{notice}</Alert>}
      <Card className="space-y-4">
        <h2 className="font-semibold">レビューIDと管理用シークレットを入力</h2>
        {stored.length > 0 && (
          <div className="space-y-1">
            <Label htmlFor="stored">この端末に保存した管理情報</Label>
            <Select
              id="stored"
              defaultValue=""
              onChange={(e) => {
                const s = stored.find((x) => x.reviewId === e.target.value);
                if (s) {
                  setReviewId(s.reviewId);
                  setSecret(s.managementSecret);
                }
              }}
            >
              <option value="">選択してください</option>
              {stored.map((s) => (
                <option key={s.reviewId} value={s.reviewId}>{s.label}</option>
              ))}
            </Select>
          </div>
        )}
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            void load();
          }}
        >
          <div className="space-y-1">
            <Label htmlFor="rid">レビューID</Label>
            <Input id="rid" value={reviewId} onChange={(e) => setReviewId(e.target.value)} autoComplete="off" spellCheck={false} />
          </div>
          <div className="space-y-1">
            <Label htmlFor="secret">管理用シークレット</Label>
            <Input id="secret" type="password" value={secret} onChange={(e) => setSecret(e.target.value)} autoComplete="off" spellCheck={false} />
          </div>
          <Button type="submit" disabled={busy || !reviewId || !secret}>{busy ? "確認中…" : "投稿状態を確認"}</Button>
        </form>
        <p className="text-xs text-ink-muted">
          管理用シークレットを紛失した場合、本人確認による復旧はできません。匿名性を維持するため、メールアドレスと投稿を結び付けていないためです。
        </p>
      </Card>
      {error && (
        error.status === 401 ? <StateMessage state="unauthorized" action={{ href: "/auth?next=/review/manage", label: "認証する" }} /> :
        error.status === 429 ? <StateMessage state="rate_limited" /> :
        <Alert variant="danger">{error.message}</Alert>
      )}
      {status && (
        <Card className="space-y-3">
          <h2 className="font-semibold">{status.review.courseName}（{formatOfferingLabel(status.review)}）</h2>
          <dl className="space-y-1 text-sm">
            <div><dt className="inline text-ink-muted">状態：</dt><dd className="inline">{labelOf(REVIEW_STATUS_LABELS, status.review.status)}</dd></div>
            {status.review.commentStatus && (
              <div><dt className="inline text-ink-muted">自由記述：</dt><dd className="inline">{labelOf(COMMENT_STATUS_LABELS, status.review.commentStatus)}</dd></div>
            )}
            <div><dt className="inline text-ink-muted">投稿日／更新日：</dt><dd className="inline">{status.review.createdDate}／{status.review.updatedDate}</dd></div>
          </dl>
          {status.pendingReasons.length > 0 && (
            <Alert variant="warn" title="確認が必要な点">
              <ul className="list-disc pl-5">{status.pendingReasons.map((r) => <li key={r}>{r}</li>)}</ul>
              <p className="mt-1">内容に誤りがあれば修正してください。修正後に再判定されます。</p>
            </Alert>
          )}
          <div className="flex flex-wrap gap-2">
            <Button onClick={() => setEditing(true)}>内容を編集（成績の更新など）</Button>
            <Button variant="destructive" onClick={() => void remove()} disabled={busy}>
              <Trash2 className="size-4" aria-hidden /> 削除する
            </Button>
          </div>
        </Card>
      )}
    </div>
  );
}
