import {
  DISPLAY_GPA_SEGMENTS,
  GPA_BAND_LABELS,
  TIME_BAND_LABELS,
} from "@/features/reviews/labels";
import { largestRemainderPercent } from "@/features/scoring/stats";
import type { CategoricalAggregate, InternalAggregate, RatingAggregate } from "./aggregate";
import { completenessLabel, completenessScore, COMPLETENESS_LABEL_TEXT, type CompletenessLabel } from "./completeness";
import {
  complementarySuppression,
  countBand,
  publicGradeDistribution,
  type GradeDistributionResult,
  type PrivacyThresholds,
} from "./privacy";

export const PUBLIC_STATS_VERSION = "public-stats-1.0.0";

/** 回答が分かれていると判定する最大割合（最多回答の割合がこれ未満なら「回答が分かれています」） */
export const CONSENSUS_SHARE = 0.6;

export interface PublicRating {
  mean: number; // 小数 1 桁
  median: number;
  distribution: number[]; // 1..5 の割合（%）
}

export interface PublicFact {
  multi: boolean;
  divided: boolean;
  top: string | null;
  distribution: { value: string; percent: number }[];
}

export interface PublicSegmentStats {
  segment: string; // "ALL" | GpaBand
  segmentLabel: string;
  available: boolean;
  reason?: "INSUFFICIENT_DATA" | "PRIVACY";
  reviewCountBand: string;
  difficulty?: PublicRating | null;
  workload?: PublicRating | null;
  clarity?: PublicRating | null;
  weeklyStudy?: {
    medianBand: string | null;
    medianBandLabel: string | null;
    approxMeanMinutes: number | null;
    distribution: { value: string; percent: number }[];
  } | null;
  facts?: Record<string, PublicFact>;
  grades: GradeDistributionResult;
}

export interface PublicStatisticsPayload {
  version: string;
  scope: "OFFERING" | "COURSE_CROSS_YEAR";
  calculatedDate: string;
  completeness: { score: number | null; label: CompletenessLabel; labelText: string };
  overall: PublicSegmentStats;
  segments: PublicSegmentStats[];
  notes: string[];
}

const round1 = (x: number) => Math.round(x * 10) / 10;

function publicRating(r: RatingAggregate, minGroup: number): PublicRating | null {
  if (r.n < minGroup || r.weightedMean === null || r.median === null) return null;
  return { mean: round1(r.weightedMean), median: r.median, distribution: largestRemainderPercent(r.weightedCounts) };
}

function publicFact(c: CategoricalAggregate, minGroup: number): PublicFact | null {
  if (c.n < minGroup) return null;
  const entries = Object.entries(c.weighted).sort((a, b) => b[1] - a[1]);
  const totalW = c.multi
    ? Object.values(c.weighted).reduce((a, b) => a + b, 0) // 複数選択：選択数ベース
    : entries.reduce((s, [, w]) => s + w, 0);
  const percents = largestRemainderPercent(entries.map(([, w]) => w));
  const topShare = entries.length && totalW > 0 ? entries[0]![1] / totalW : 0;
  return {
    multi: c.multi,
    divided: !c.multi && entries.length > 1 && topShare < CONSENSUS_SHARE,
    top: entries[0]?.[0] ?? null,
    distribution: entries.map(([value], i) => ({ value, percent: percents[i]! })),
  };
}

function segmentStats(
  segment: string,
  agg: InternalAggregate | undefined,
  t: PrivacyThresholds,
  opts: { gradesVisible: boolean; visible: boolean },
): PublicSegmentStats {
  const label = segment === "ALL" ? "全体" : (GPA_BAND_LABELS as Record<string, string>)[segment] ?? segment;
  const n = agg?.reviewCount ?? 0;
  if (!agg || !opts.visible) {
    return {
      segment,
      segmentLabel: label,
      available: false,
      reason: n === 0 || n < t.minGroup ? "INSUFFICIENT_DATA" : "PRIVACY",
      reviewCountBand: countBand(n, t.minGroup),
      grades: { available: false, reason: n < t.minGroup ? "INSUFFICIENT_DATA" : "PRIVACY" },
    };
  }
  const study = agg.weeklyStudy;
  const studyDist = publicFact(study.categorical, t.minGroup);
  return {
    segment,
    segmentLabel: label,
    available: true,
    // 有効サンプルサイズは件数区間の内側の件数を漏らすため公開しない（監査 STAT-01）
    reviewCountBand: countBand(n, t.minGroup),
    difficulty: publicRating(agg.difficulty, t.minGroup),
    workload: publicRating(agg.workload, t.minGroup),
    clarity: publicRating(agg.clarity, t.minGroup),
    weeklyStudy:
      study.n >= t.minGroup
        ? {
            medianBand: study.medianBand,
            medianBandLabel: study.medianBand ? (TIME_BAND_LABELS as Record<string, string>)[study.medianBand] ?? null : null,
            approxMeanMinutes: study.weightedMeanMinutes === null ? null : Math.round(study.weightedMeanMinutes / 15) * 15,
            distribution: studyDist?.distribution ?? [],
          }
        : null,
    facts: Object.fromEntries(
      Object.entries(agg.facts)
        .map(([k, v]) => [k, publicFact(v, t.minGroup)] as const)
        .filter(([, v]) => v !== null),
    ) as Record<string, PublicFact>,
    grades: opts.gradesVisible
      ? publicGradeDistribution(agg.grades.raw, agg.grades.weighted, agg.grades.n, t)
      : { available: false, reason: agg.grades.n < t.minGroup ? "INSUFFICIENT_DATA" : "PRIVACY" },
  };
}

/**
 * 内部集計から公開用 DTO を生成する。抑制前の数値は一切含めない。
 */
export function buildPublicStatistics(input: {
  scope: "OFFERING" | "COURSE_CROSS_YEAR";
  overall: InternalAggregate;
  bySegment: Record<string, InternalAggregate>;
  metadataQuality: number;
  thresholds: PrivacyThresholds;
  calculatedDate: string;
  /**
   * 件数は十分でも、他の公開統計との差分から非公開の少数レビューが逆算できる場合に全体を非公開にする
   * （年度横断集計：監査 STAT-03）。
   */
  forceSuppress?: boolean;
}): PublicStatisticsPayload {
  const t = input.thresholds;
  const total = input.overall.reviewCount;
  const overallVisible = total >= t.minGroup && !input.forceSuppress;

  const groups = DISPLAY_GPA_SEGMENTS.map((k) => ({ key: k, count: input.bySegment[k]?.reviewCount ?? 0 }));
  const visibleSegments = overallVisible ? complementarySuppression(total, groups, t.minGroup) : new Set<string>();
  const gradeGroups = DISPLAY_GPA_SEGMENTS.filter((k) => visibleSegments.has(k)).map((k) => ({
    key: k,
    count: input.bySegment[k]?.grades.n ?? 0,
  }));
  const visibleGradeSegments = complementarySuppression(input.overall.grades.n, gradeGroups, t.minGroup);

  const score = completenessScore({
    reviewCount: total,
    effectiveSampleSize: input.overall.effectiveSampleSize,
    meanQuality: input.overall.meanQuality,
    meanFreshness: input.overall.meanFreshness,
    metadataQuality: input.metadataQuality,
  });
  const label = completenessLabel(score, overallVisible);

  return {
    version: PUBLIC_STATS_VERSION,
    scope: input.scope,
    calculatedDate: input.calculatedDate,
    completeness: {
      // 数値の指標は有効サンプルサイズから算出され件数を漏らすため公開しない（ラベルのみ。監査 STAT-01）
      score: null,
      label,
      labelText: COMPLETENESS_LABEL_TEXT[label],
    },
    overall: segmentStats("ALL", input.overall, t, { visible: overallVisible, gradesVisible: overallVisible }),
    segments: DISPLAY_GPA_SEGMENTS.map((k) =>
      segmentStats(k, input.bySegment[k], t, {
        visible: visibleSegments.has(k),
        gradesVisible: visibleGradeSegments.has(k),
      }),
    ),
    notes: [
      "件数はレビュー件数であり、異なる実在学生数とは限りません。",
      "GPA帯・獲得成績は自己申告であり、大学による確認済み情報ではありません。",
      "成績分布は成績確定済みレビューのみを対象とし、大学全体の公式な成績分布とは異なります。",
      "「6時間超」の代表値は420分と仮定しています。",
    ],
  };
}
