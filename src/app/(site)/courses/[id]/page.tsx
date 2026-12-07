import { AlertTriangle, ExternalLink, SquarePen } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardDescription, CardTitle } from "@/components/ui/card";
import { formatOfferingLabel, formatSchedules } from "@/features/courses/format";
import { ReportDialog } from "@/features/moderation/components/report-dialog";
import { ReviewList } from "@/features/reviews/components/review-list";
import {
  ASSESSMENT_METHOD_LABELS,
  CAMPUS_LABELS,
  CHANGE_FLAG_LABELS,
  CLASS_FORMAT_LABELS,
  COURSE_TYPE_LABELS,
  METADATA_STATUS_LABELS,
  labelOf,
} from "@/features/reviews/labels";
import { StatsDashboard } from "@/features/statistics/components/stats-dashboard";
import { formatJstDate } from "@/lib/dates";
import { AppError } from "@/lib/errors";
import { requireUuid } from "@/server/http/params";
import { requireStudentPage } from "@/server/page-auth";
import { getCourse } from "@/server/services/course-service";
import { getPublicOfferingStatistics } from "@/server/services/statistics-service";

export const metadata: Metadata = { title: "講義詳細" };
export const dynamic = "force-dynamic";

export default async function CoursePage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { id } = await params;
  const sp = await searchParams;
  await requireStudentPage(`/courses/${id}`);
  let data;
  try {
    data = await getCourse(requireUuid(id));
  } catch (e) {
    if (e instanceof AppError && e.status === 404) notFound();
    throw e;
  }
  const { course, offerings, crossYearStatistics } = data;
  const yearStats = await Promise.all(offerings.map(async (o) => ({ o, s: await getPublicOfferingStatistics(o.id) })));
  const today = new Date().toISOString().slice(0, 10);
  // 既定の開講クラス：統計を公開中の最新年度 → 開講済みの最新年度 → 最新年度（監査 UX-01：
  // 未開講でレビューのない年度が既定になり、データのある年度が隠れていた）
  const defaultOffering =
    yearStats.find((y) => y.s?.overall.available)?.o ??
    offerings.find((o) => o.startDate <= today) ??
    offerings[0];
  const selectedId = typeof sp.offering === "string" ? sp.offering : defaultOffering?.id;
  const offering = offerings.find((o) => o.id === selectedId) ?? defaultOffering;
  const offeringStats = yearStats.find((y) => y.o.id === offering?.id)?.s ?? null;

  return (
    <div className="space-y-6">
      {/* A. 基本情報（公式情報） */}
      <Card aria-labelledby="course-title">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <p className="font-mono text-xs text-ink-muted">{course.courseCode}</p>
            <h1 id="course-title" className="text-xl font-bold">{course.nameJa}</h1>
            {course.nameEn && <p className="text-sm text-ink-muted">{course.nameEn}</p>}
          </div>
          <Badge variant="outline">科目マスタ（公式情報に基づく）</Badge>
        </div>
        <dl className="mt-4 grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
          <div><dt className="inline text-ink-muted">所属：</dt><dd className="inline">{course.department.facultyName} {course.department.departmentName}</dd></div>
          <div><dt className="inline text-ink-muted">区分・単位：</dt><dd className="inline">{labelOf(COURSE_TYPE_LABELS, course.courseType)}・{course.credits}単位</dd></div>
          {offering && (
            <>
              <div><dt className="inline text-ink-muted">担当教員：</dt><dd className="inline">{offering.instructors.map((i) => i.displayName).join("、") || "未登録"}</dd></div>
              <div><dt className="inline text-ink-muted">年度・学期：</dt><dd className="inline">{formatOfferingLabel(offering)}</dd></div>
              <div><dt className="inline text-ink-muted">時間割：</dt><dd className="inline">{formatSchedules(offering.schedules)}</dd></div>
              <div><dt className="inline text-ink-muted">キャンパス：</dt><dd className="inline">{labelOf(CAMPUS_LABELS, offering.campus)}</dd></div>
              <div><dt className="inline text-ink-muted">公式の授業形態：</dt><dd className="inline">{offering.officialFormat ? labelOf(CLASS_FORMAT_LABELS, offering.officialFormat) : "未登録"}</dd></div>
              <div><dt className="inline text-ink-muted">マスタ状態：</dt><dd className="inline">{labelOf(METADATA_STATUS_LABELS, offering.metadataStatus)}</dd></div>
            </>
          )}
        </dl>
        {offering?.officialAssessmentWeights && (
          <p className="mt-3 text-sm">
            <span className="text-ink-muted">公式シラバス上の配点：</span>
            {Object.entries(offering.officialAssessmentWeights).map(([k, v]) => `${labelOf(ASSESSMENT_METHOD_LABELS, k)} ${v}%`).join("、")}
          </p>
        )}
        <div className="mt-4 flex flex-wrap gap-2">
          {offering?.syllabusUrl && (
            <Button asChild variant="outline" size="sm">
              <a href={offering.syllabusUrl} target="_blank" rel="noopener noreferrer">
                公式シラバスを確認 <ExternalLink className="size-3.5" aria-hidden />
              </a>
            </Button>
          )}
          {offering && offering.startDate <= today && (
            <Button asChild size="sm">
              <Link href={`/review/new?offering=${offering.id}`}>
                <SquarePen className="size-4" aria-hidden /> この講義のレビューを投稿
              </Link>
            </Button>
          )}
          {offering && <ReportDialog endpoint={`/api/offerings/${offering.id}/report`} targetLabel="講義情報" />}
        </div>
        {offering && offering.changeFlags.length > 0 && (
          <Alert variant="warn" className="mt-4" title="過去の年度から変更があります">
            {offering.changeFlags.map((f) => labelOf(CHANGE_FLAG_LABELS, f)).join("。")}。過去の年度のレビューは参考程度にご覧ください。
          </Alert>
        )}
      </Card>

      {offerings.length > 1 && (
        <nav aria-label="開講クラスの切り替え" className="flex flex-wrap gap-2">
          {offerings.map((o) => (
            <Link
              key={o.id}
              href={`/courses/${course.id}?offering=${o.id}`}
              aria-current={o.id === offering?.id ? "page" : undefined}
              className={`rounded-full border px-3 py-1.5 text-sm ${o.id === offering?.id ? "border-accent bg-accent-soft font-semibold text-accent-strong" : "border-border bg-surface"}`}
            >
              {formatOfferingLabel(o)}
            </Link>
          ))}
        </nav>
      )}

      {/* B〜E. レビュー集計（利用者の自己申告） */}
      {offering ? (
        <Card aria-labelledby="stats-title" className="border-accent/30">
          <CardTitle id="stats-title">レビュー集計（利用者の自己申告）</CardTitle>
          <CardDescription>公式情報ではなく、履修した学生の回答をまとめたものです。</CardDescription>
          <div className="mt-4">
            <StatsDashboard payload={offeringStats} offeringLabel={formatOfferingLabel(offering)} />
          </div>
        </Card>
      ) : (
        <Alert variant="info">この科目には登録された開講クラスがありません。</Alert>
      )}

      {/* F. 年度別比較 */}
      <Card aria-labelledby="years-title">
        <CardTitle id="years-title">年度別の比較</CardTitle>
        <CardDescription>各年度の値はその年度の集計です。年度横断の値は講義終了からの経過年数に応じて古い年度の重みを下げています（半減期2年）。</CardDescription>
        {/* 狭い画面では表を横スクロールする。スクロールできることが見えないと右の列が欠けて見えるため明示する（監査 UX-03） */}
        <p className="mt-3 text-xs text-ink-muted sm:hidden">表は横にスクロールできます。</p>
        <div className="mt-2 overflow-x-auto sm:mt-4" tabIndex={0} role="region" aria-labelledby="years-title">
          <table className="w-full min-w-[32rem] text-left text-sm [&_td]:pr-3 [&_td]:whitespace-nowrap [&_th]:pr-3">
            <thead>
              <tr className="border-b border-border">
                <th scope="col" className="py-2 font-medium">開講クラス</th>
                <th scope="col" className="py-2 font-medium">難易度</th>
                <th scope="col" className="py-2 font-medium">学習負荷</th>
                <th scope="col" className="py-2 font-medium">件数</th>
                <th scope="col" className="py-2 font-medium">注意</th>
              </tr>
            </thead>
            <tbody>
              {crossYearStatistics && (
                <tr className="border-b border-border bg-surface-muted">
                  <th scope="row" className="py-2 font-medium">全年度（鮮度重み付き）</th>
                  <td className="py-2 tabular-nums">{crossYearStatistics.overall.difficulty?.mean.toFixed(1) ?? "データ不足"}</td>
                  <td className="py-2 tabular-nums">{crossYearStatistics.overall.workload?.mean.toFixed(1) ?? "データ不足"}</td>
                  <td className="py-2">{crossYearStatistics.overall.reviewCountBand}</td>
                  <td className="py-2 text-xs text-ink-muted">除外指定された年度は含みません</td>
                </tr>
              )}
              {yearStats.map(({ o, s }) => {
                const old = new Date().getFullYear() - o.academicYear >= 3;
                return (
                  <tr key={o.id} className="border-b border-border/60">
                    <th scope="row" className="py-2 font-normal">
                      <Link href={`/courses/${course.id}?offering=${o.id}`} className="text-accent underline-offset-4 hover:underline">{formatOfferingLabel(o)}</Link>
                    </th>
                    <td className="py-2 tabular-nums">{s?.overall.available ? (s.overall.difficulty?.mean.toFixed(1) ?? "データ不足") : "データ不足"}</td>
                    <td className="py-2 tabular-nums">{s?.overall.available ? (s.overall.workload?.mean.toFixed(1) ?? "データ不足") : "データ不足"}</td>
                    <td className="py-2">{s?.overall.reviewCountBand ?? "レビューなし"}</td>
                    <td className="py-2 text-xs">
                      {(old || o.changeFlags.length > 0) && (
                        <span className="inline-flex items-center gap-1 text-warn">
                          <AlertTriangle className="size-3.5" aria-hidden />
                          {[old ? "古い年度" : null, ...o.changeFlags.map((f) => labelOf(CHANGE_FLAG_LABELS, f))].filter(Boolean).join("・")}
                        </span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </Card>

      {/* G. レビュー一覧 */}
      {offering && (
        <Card aria-labelledby="reviews-title">
          <CardTitle id="reviews-title">レビュー一覧（{formatOfferingLabel(offering)}）</CardTitle>
          <CardDescription>十分な件数が集まった開講クラスのみ表示します。自由記述は審査を通過したもののみ表示されます。</CardDescription>
          <div className="mt-4">
            <ReviewList offeringId={offering.id} />
          </div>
        </Card>
      )}
      {offering && <p className="text-xs text-ink-muted">開講期間：{formatJstDate(offering.startDate)}〜{formatJstDate(offering.endDate)}</p>}
    </div>
  );
}
