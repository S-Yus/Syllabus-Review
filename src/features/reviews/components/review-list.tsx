"use client";

import { useCallback, useEffect, useState } from "react";
import { StateMessage, stateFromError } from "@/components/state-message";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ReportDialog } from "@/features/moderation/components/report-dialog";
import {
  ASSESSMENT_METHOD_LABELS,
  ASSIGNMENT_FREQUENCY_LABELS,
  ATTENDANCE_FREQUENCY_LABELS,
  ATTENDANCE_METHOD_LABELS,
  CLARITY_LABELS,
  CLASS_FORMAT_LABELS,
  DIFFICULTY_LABELS,
  EXAM_FORMAT_LABELS,
  MATERIAL_POLICY_LABELS,
  TIME_BAND_LABELS,
  WORKLOAD_LABELS,
  YES_NO_UNKNOWN_LABELS,
  labelOf,
} from "@/features/reviews/labels";
import type { ApiError} from "@/lib/client/api";
import { api } from "@/lib/client/api";
import type { PublicReviewDto } from "@/server/services/dto";

interface ListResponse {
  available: boolean;
  items: PublicReviewDto[];
  page: number;
  totalPages: number;
}

const masked = (v: string, labels: Record<string, string>) => (v === "MASKED" ? "（少数回答のため非表示）" : labelOf(labels, v));

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex gap-2">
      <dt className="w-32 shrink-0 text-ink-muted">{label}</dt>
      <dd>{value}</dd>
    </div>
  );
}

export function ReviewList({ offeringId }: { offeringId: string }) {
  const [page, setPage] = useState(1);
  const [data, setData] = useState<ListResponse | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async (p: number) => {
    setLoading(true);
    setError(null);
    try {
      setData(await api<ListResponse>(`/api/offerings/${offeringId}/reviews?page=${p}&pageSize=10`));
    } catch (e) {
      setError(e as ApiError);
    } finally {
      setLoading(false);
    }
  }, [offeringId]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- 外部状態（ネットワーク・localStorage・セッション）との同期
    void load(page);
  }, [load, page]);

  if (loading && !data) return <StateMessage state="loading" compact />;
  if (error) return <StateMessage state={stateFromError(error)} compact action={<Button variant="outline" onClick={() => void load(page)}>再試行</Button>}>{error.message}</StateMessage>;
  if (!data || !data.available) return <StateMessage state="insufficient_data" compact />;
  if (data.items.length === 0) return <StateMessage state="empty" compact title="公開中のレビューはありません" />;

  return (
    <div className="space-y-4">
      <p className="text-xs text-ink-muted">
        個人の特定を防ぐため、投稿者のGPA帯・獲得成績・投稿日時は個別レビューに表示しません。表示順は投稿順ではありません。
      </p>
      <ul className="space-y-3">
        {data.items.map((r) => (
          <li key={r.id} className="space-y-3 rounded-md border border-border p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Badge variant="outline">{r.academicYear}年度</Badge>
              <ReportDialog endpoint={`/api/reviews/${r.id}/report`} targetLabel="このレビュー" />
            </div>
            <dl className="grid gap-1 text-sm md:grid-cols-2">
              <Row label="授業形態" value={masked(r.observedFormat, CLASS_FORMAT_LABELS)} />
              <Row label="出席確認" value={masked(r.attendanceFrequency, ATTENDANCE_FREQUENCY_LABELS)} />
              <Row label="確認方法" value={r.attendanceMethods.map((m) => labelOf(ATTENDANCE_METHOD_LABELS, m)).join("、")} />
              <Row label="課題頻度" value={masked(r.assignmentFrequency, ASSIGNMENT_FREQUENCY_LABELS)} />
              <Row label="週の学習時間" value={masked(r.weeklyStudyTime, TIME_BAND_LABELS)} />
              <Row label="評価方法" value={r.assessmentMethods.map((m) => labelOf(ASSESSMENT_METHOD_LABELS, m)).join("、")} />
              <Row label="中間／期末試験" value={`${masked(r.midtermExam, YES_NO_UNKNOWN_LABELS)}／${masked(r.finalExam, YES_NO_UNKNOWN_LABELS)}`} />
              <Row label="試験形式" value={r.examFormats.length ? r.examFormats.map((m) => labelOf(EXAM_FORMAT_LABELS, m)).join("、") : "—"} />
              <Row label="持ち込み（期末）" value={masked(r.finalMaterialPolicy, MATERIAL_POLICY_LABELS)} />
              <Row label="難易度" value={r.perceivedDifficulty ? `${r.perceivedDifficulty}（${DIFFICULTY_LABELS[r.perceivedDifficulty]}）` : "不明"} />
              <Row label="学習負荷" value={r.workloadRating ? `${r.workloadRating}（${WORKLOAD_LABELS[r.workloadRating]}）` : "不明"} />
              <Row label="評価基準" value={r.evaluationClarity ? `${r.evaluationClarity}（${CLARITY_LABELS[r.evaluationClarity]}）` : "不明"} />
            </dl>
            {r.comment && (
              <blockquote className="whitespace-pre-wrap border-l-4 border-border pl-3 text-sm">{r.comment}</blockquote>
            )}
          </li>
        ))}
      </ul>
      {data.totalPages > 1 && (
        <nav aria-label="レビューのページ送り" className="flex items-center justify-center gap-2">
          <Button variant="outline" size="sm" disabled={page <= 1 || loading} onClick={() => setPage((p) => p - 1)}>前へ</Button>
          <span className="text-sm text-ink-muted">{data.page} / {data.totalPages}</span>
          <Button variant="outline" size="sm" disabled={page >= data.totalPages || loading} onClick={() => setPage((p) => p + 1)}>次へ</Button>
        </nav>
      )}
    </div>
  );
}
