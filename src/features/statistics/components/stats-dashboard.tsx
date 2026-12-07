"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { useSession } from "@/components/session-provider";
import { StateMessage } from "@/components/state-message";
import { Badge } from "@/components/ui/badge";
import {
  ASSESSMENT_METHOD_LABELS,
  ASSIGNMENT_FREQUENCY_LABELS,
  ATTENDANCE_FREQUENCY_LABELS,
  ATTENDANCE_METHOD_LABELS,
  ATTENDANCE_REQUIREMENT_LABELS,
  ACTIVITY_FREQUENCY_LABELS,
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
import type { PublicFact, PublicSegmentStats, PublicStatisticsPayload } from "@/features/statistics/public";
import { samplingUncertaintyHint } from "@/features/statistics/privacy";
import { FactBars, PercentBarChart } from "./charts";

type Payload = PublicStatisticsPayload & { gpaDifficultyCorrelation?: number | null };

const FACT_DEFS: { key: string; title: string; labels: Record<string, string> }[] = [
  { key: "observedFormat", title: "実際の授業形態", labels: CLASS_FORMAT_LABELS },
  { key: "attendanceFrequency", title: "出席確認の頻度", labels: ATTENDANCE_FREQUENCY_LABELS },
  { key: "attendanceRequired", title: "出席の必須度", labels: ATTENDANCE_REQUIREMENT_LABELS },
  { key: "attendanceMethods", title: "出席確認の方法（複数回答）", labels: ATTENDANCE_METHOD_LABELS },
  { key: "assignmentFrequency", title: "課題・レポートの頻度", labels: ASSIGNMENT_FREQUENCY_LABELS },
  { key: "groupWorkFrequency", title: "グループワーク", labels: ACTIVITY_FREQUENCY_LABELS },
  { key: "midtermExam", title: "中間試験", labels: YES_NO_UNKNOWN_LABELS },
  { key: "finalExam", title: "期末試験", labels: YES_NO_UNKNOWN_LABELS },
  { key: "examFormats", title: "試験形式（複数回答）", labels: EXAM_FORMAT_LABELS },
  { key: "midtermMaterialPolicy", title: "中間試験の持ち込み", labels: MATERIAL_POLICY_LABELS },
  { key: "finalMaterialPolicy", title: "期末試験の持ち込み", labels: MATERIAL_POLICY_LABELS },
  { key: "assessmentMethods", title: "評価方法（複数回答）", labels: ASSESSMENT_METHOD_LABELS },
];

function Metric({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="rounded-md border border-border p-3">
      <dt className="text-xs text-ink-muted">{label}</dt>
      <dd className="mt-1 text-lg font-semibold tabular-nums">{value}</dd>
      {sub && <dd className="text-xs text-ink-muted">{sub}</dd>}
    </div>
  );
}

function ratingValue(r: PublicSegmentStats["difficulty"], labels: Record<number, string>) {
  if (!r) return { value: "データ不足", sub: undefined };
  return { value: r.mean.toFixed(1), sub: `中央値 ${r.median}（${labels[r.median] ?? ""}）／5段階` };
}

function factText(f: PublicFact, labels: Record<string, string>) {
  if (f.multi) return null;
  if (f.divided) return <Badge variant="warn">回答が分かれています</Badge>;
  return <Badge>{labelOf(labels, f.top)}が多数</Badge>;
}

export function StatsDashboard({ payload, offeringLabel }: { payload: Payload | null; offeringLabel: string }) {
  const session = useSession();
  const [segment, setSegment] = useState<string>("ALL");
  const options = useMemo(
    () => [
      { key: "ALL", label: "全体" },
      { key: "MINE", label: "自分と同じGPA帯" },
      ...(payload?.segments ?? []).map((s) => ({ key: s.segment, label: s.segmentLabel })),
    ],
    [payload],
  );

  if (!payload) {
    return <StateMessage state="insufficient_data" title="まだ集計がありません">この開講クラスの集計は次回の定期更新で作成されます。</StateMessage>;
  }

  const mineBand = session.gpaBand && session.gpaBand !== "UNDISCLOSED" ? session.gpaBand : null;
  let current: PublicSegmentStats | undefined;
  let needsGpa = false;
  if (segment === "ALL") current = payload.overall;
  else if (segment === "MINE") {
    if (!mineBand) needsGpa = true;
    else current = payload.segments.find((s) => s.segment === mineBand);
  } else current = payload.segments.find((s) => s.segment === segment);

  const diff = current?.available ? ratingValue(current.difficulty ?? null, DIFFICULTY_LABELS) : null;
  const work = current?.available ? ratingValue(current.workload ?? null, WORKLOAD_LABELS) : null;
  const clar = current?.available ? ratingValue(current.clarity ?? null, CLARITY_LABELS) : null;

  return (
    <div className="space-y-6">
      <div>
        <p id="segment-label" className="mb-2 text-sm font-medium">集計対象（GPA帯別分析）</p>
        <div role="radiogroup" aria-labelledby="segment-label" className="flex flex-wrap gap-2">
          {options.map((o) => (
            <button
              key={o.key}
              type="button"
              role="radio"
              aria-checked={segment === o.key}
              onClick={() => setSegment(o.key)}
              className={`min-h-9 rounded-full border px-3 text-sm ${
                segment === o.key ? "border-accent bg-accent-soft font-semibold text-accent-strong" : "border-border bg-surface hover:bg-surface-muted"
              }`}
            >
              {o.label}
            </button>
          ))}
        </div>
        <p className="mt-2 text-xs text-ink-muted">
          GPA帯は自己申告です。GPA帯ごとの違いは講義との相性を示す参考情報であり、投稿の信頼性を示すものではありません。
        </p>
      </div>

      {needsGpa ? (
        <StateMessage state="empty" title="GPA帯が未設定です" action={{ href: "/settings", label: "設定画面でGPA帯を設定する" }}>
          「自分と同じGPA帯」を表示するには、設定画面でGPA帯を選択してください。
        </StateMessage>
      ) : !current || !current.available ? (
        current?.reason === "UPDATING" ? (
          <StateMessage state="insufficient_data">
            レビューの削除・編集があったため、個人の特定を防ぐ目的で、次回の定期更新までGPA帯別の集計を表示していません。「全体」の集計はご覧いただけます。
          </StateMessage>
        ) : (
          <StateMessage state="insufficient_data">
            個人の特定を防ぐため、十分なレビューが集まるまで詳細を表示しません。
            {current && <span className="mt-1 block">レビュー件数：{current.reviewCountBand}</span>}
          </StateMessage>
        )
      ) : (
        <>
          <section aria-labelledby="overview-h" className="space-y-3">
            <h3 id="overview-h" className="font-semibold">
              概要（{current.segmentLabel}・{offeringLabel}）
            </h3>
            <dl className="grid grid-cols-2 gap-3 md:grid-cols-4">
              <Metric label="難易度" value={diff!.value} sub={diff!.sub} />
              <Metric label="学習負荷" value={work!.value} sub={work!.sub} />
              <Metric
                label="週あたりの授業外学習"
                value={current.weeklyStudy?.medianBandLabel ?? "データ不足"}
                sub={current.weeklyStudy ? "中央の区分" : undefined}
              />
              <Metric label="評価基準の明確さ" value={clar!.value} sub={clar!.sub} />
              <Metric label="レビュー件数" value={current.reviewCountBand} />
              {segment === "ALL" && (
                <Metric label="情報の充実度" value={payload.completeness.labelText} sub={payload.completeness.score !== null ? `指標 ${payload.completeness.score}/100` : undefined} />
              )}
              {current.facts?.assignmentFrequency && (
                <Metric
                  label="課題頻度"
                  value={
                    current.facts.assignmentFrequency.divided
                      ? "回答が分かれています"
                      : labelOf(ASSIGNMENT_FREQUENCY_LABELS, current.facts.assignmentFrequency.top)
                  }
                />
              )}
            </dl>
            {samplingUncertaintyHint(current.reviewCountBand) && (
              <p className="text-xs text-ink-muted">{samplingUncertaintyHint(current.reviewCountBand)}（統計的な目安であり、投稿者の偏りや重複投稿による偏りは含みません）</p>
            )}
            <p className="text-xs text-ink-muted">
              平均値は妥当性指標と情報の鮮度で重み付けしています。平均だけで判断せず、分布もあわせて確認してください。充実度は講義の優劣やレビューの正確性を保証するものではありません。
            </p>
          </section>

          <section aria-labelledby="grade-h" className="space-y-2">
            <h3 id="grade-h" className="font-semibold">獲得成績の分布</h3>
            {current.grades.available ? (
              <PercentBarChart
                data={current.grades.buckets.map((b) => ({ label: b.label, percent: b.percent }))}
                caption={`成績確定済みレビューの自己申告に基づく分布です（未定は含みません）。大学全体の公式な成績分布とは異なります。${
                  current.grades.mergeLevel > 0 ? "個人の特定を防ぐため、一部の区分を統合しています。" : ""
                }`}
              />
            ) : (
              <StateMessage state="insufficient_data" compact>
                {payload.sensitiveHold
                  ? "レビューの削除・編集があったため、個人の特定を防ぐ目的で、次回の定期更新まで成績分布を表示していません。"
                  : "個人の特定を防ぐため、十分な成績回答が集まるまで成績分布を表示しません。"}
              </StateMessage>
            )}
          </section>

          {current.difficulty && (
            <section aria-labelledby="diff-h" className="space-y-2">
              <h3 id="diff-h" className="font-semibold">難易度の回答分布</h3>
              <PercentBarChart
                height={180}
                data={current.difficulty.distribution.map((p, i) => ({ label: DIFFICULTY_LABELS[i + 1]!, percent: p }))}
                caption="主観的評価（1：非常に易しい〜5：非常に難しい）の回答割合です。"
              />
            </section>
          )}

          {current.weeklyStudy && current.weeklyStudy.distribution.length > 0 && (
            <section aria-labelledby="study-h" className="space-y-2">
              <h3 id="study-h" className="font-semibold">週あたりの授業外学習時間</h3>
              <FactBars items={current.weeklyStudy.distribution.map((d) => ({ label: labelOf(TIME_BAND_LABELS, d.value), percent: d.percent }))} />
            </section>
          )}

          <section aria-labelledby="facts-h" className="space-y-3">
            <h3 id="facts-h" className="font-semibold">授業の実態（回答者の観測）</h3>
            <div className="grid gap-4 md:grid-cols-2">
              {FACT_DEFS.map((def) => {
                const f = current!.facts?.[def.key];
                if (!f) return null;
                return (
                  <div key={def.key} className="space-y-2 rounded-md border border-border p-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <h4 className="text-sm font-medium">{def.title}</h4>
                      {factText(f, def.labels)}
                    </div>
                    <FactBars items={f.distribution.map((d) => ({ label: labelOf(def.labels, d.value), percent: d.percent }))} />
                  </div>
                );
              })}
            </div>
            <p className="text-xs text-ink-muted">複数回答の項目は選択数に対する割合です。「不明」の回答は割合の計算に含めていません。</p>
          </section>

          {segment === "ALL" && payload.gpaDifficultyCorrelation !== undefined && payload.gpaDifficultyCorrelation !== null && (
            <p className="text-sm text-ink-muted">
              GPA帯と難易度の順位相関（Spearman）：{payload.gpaDifficultyCorrelation.toFixed(2)}
              （記述統計であり、因果関係や投稿の正しさを示すものではありません）
            </p>
          )}
        </>
      )}
      <ul className="list-disc space-y-1 pl-5 text-xs text-ink-muted">
        {payload.notes.map((n) => (
          <li key={n}>{n}</li>
        ))}
        <li>集計は定期的（原則週1回）に更新されます。最終更新：{payload.calculatedDate}</li>
      </ul>
      <p className="text-xs">
        <Link href="/legal/anonymity#statistics" className="text-accent underline">集計とプライバシー保護の方法</Link>
      </p>
    </div>
  );
}
