import { TIME_BAND_MINUTES, gradeToBucket, GRADE_DISPLAY_BUCKETS, type GradeBucket } from "@/features/reviews/labels";
import { effectiveSampleSize, median, weightedMean, weightedMedian } from "@/features/scoring/stats";

export const AGGREGATION_VERSION = "aggregate-1.0.0";

/** 集計に用いるレビュー（公開済みのみ。GPA 帯は重みに使わない） */
export interface StatReview {
  id: string;
  qualityScore: number;
  freshness: number;
  gpaBand: string;
  acquiredGrade: string;
  perceivedDifficulty: number | null;
  workloadRating: number | null;
  evaluationClarity: number | null;
  weeklyStudyTime: string;
  assignmentFrequency: string;
  observedFormat: string;
  attendanceFrequency: string;
  attendanceRequired: string;
  attendanceMethods: string[];
  assessmentMethods: string[];
  midtermExam: string;
  finalExam: string;
  examFormats: string[];
  midtermMaterialPolicy: string;
  finalMaterialPolicy: string;
  groupWorkFrequency: string;
}

export interface RatingAggregate {
  n: number;
  weightedMean: number | null;
  median: number | null;
  /** 1..5 の重み付き件数 */
  weightedCounts: number[];
  rawCounts: number[];
}

export interface CategoricalAggregate {
  n: number;
  /** 値ごとの重み付き件数（UNKNOWN は除外済み） */
  weighted: Record<string, number>;
  raw: Record<string, number>;
  multi: boolean;
}

export interface InternalAggregate {
  version: string;
  reviewCount: number;
  effectiveSampleSize: number;
  meanQuality: number | null;
  meanFreshness: number | null;
  difficulty: RatingAggregate;
  workload: RatingAggregate;
  clarity: RatingAggregate;
  weeklyStudy: { n: number; weightedMeanMinutes: number | null; medianBand: string | null; categorical: CategoricalAggregate };
  facts: Record<string, CategoricalAggregate>;
  grades: { n: number; weighted: Record<GradeBucket, number>; raw: Record<GradeBucket, number> };
  reviewIds: string[];
}

export function weightOf(r: Pick<StatReview, "qualityScore" | "freshness">): number {
  // w_i = q_i × f_i（GPA 帯は含めない）
  return (r.qualityScore / 100) * r.freshness;
}

function rating(reviews: StatReview[], pick: (r: StatReview) => number | null): RatingAggregate {
  const vals: number[] = [];
  const ws: number[] = [];
  const weightedCounts = [0, 0, 0, 0, 0];
  const rawCounts = [0, 0, 0, 0, 0];
  for (const r of reviews) {
    const v = pick(r);
    if (v === null || v < 1 || v > 5) continue; // 未回答・不明は分母に含めない
    const w = weightOf(r);
    vals.push(v);
    ws.push(w);
    weightedCounts[v - 1]! += w;
    rawCounts[v - 1]! += 1;
  }
  return { n: vals.length, weightedMean: weightedMean(vals, ws), median: weightedMedian(vals, ws), weightedCounts, rawCounts };
}

function categorical(reviews: StatReview[], pick: (r: StatReview) => string | string[]): CategoricalAggregate {
  const weighted: Record<string, number> = {};
  const raw: Record<string, number> = {};
  let n = 0;
  let multi = false;
  for (const r of reviews) {
    const v = pick(r);
    const values = Array.isArray(v) ? v : [v];
    if (Array.isArray(v)) multi = true;
    const known = values.filter((x) => x !== "UNKNOWN");
    if (known.length === 0) continue;
    n++;
    const w = weightOf(r);
    for (const x of known) {
      weighted[x] = (weighted[x] ?? 0) + w;
      raw[x] = (raw[x] ?? 0) + 1;
    }
  }
  return { n, weighted, raw, multi };
}

const STUDY_BANDS = ["MIN_0_30", "MIN_30_60", "HOUR_1_2", "HOUR_2_4", "HOUR_4_6", "HOUR_6_PLUS"];

export function aggregate(reviews: StatReview[]): InternalAggregate {
  const weights = reviews.map(weightOf);
  const studyKnown = reviews.filter((r) => TIME_BAND_MINUTES[r.weeklyStudyTime]);
  const studyMinutes = studyKnown.map((r) => TIME_BAND_MINUTES[r.weeklyStudyTime]!.representative);
  const studyIdx = studyKnown.map((r) => STUDY_BANDS.indexOf(r.weeklyStudyTime));
  const medianIdx = weightedMedian(studyIdx, studyKnown.map(weightOf));

  const gradesWeighted = Object.fromEntries(GRADE_DISPLAY_BUCKETS.map((b) => [b, 0])) as Record<GradeBucket, number>;
  const gradesRaw = Object.fromEntries(GRADE_DISPLAY_BUCKETS.map((b) => [b, 0])) as Record<GradeBucket, number>;
  let gradeN = 0;
  for (const r of reviews) {
    const b = gradeToBucket(r.acquiredGrade); // 未定・単位認定・該当なしは分母から除外
    if (!b) continue;
    gradeN++;
    gradesWeighted[b] += weightOf(r);
    gradesRaw[b] += 1;
  }

  return {
    version: AGGREGATION_VERSION,
    reviewCount: reviews.length,
    effectiveSampleSize: effectiveSampleSize(weights),
    meanQuality: weightedMean(
      reviews.map((r) => r.qualityScore / 100),
      reviews.map((r) => r.freshness),
    ),
    meanFreshness: reviews.length ? reviews.reduce((s, r) => s + r.freshness, 0) / reviews.length : null,
    difficulty: rating(reviews, (r) => r.perceivedDifficulty),
    workload: rating(reviews, (r) => r.workloadRating),
    clarity: rating(reviews, (r) => r.evaluationClarity),
    weeklyStudy: {
      n: studyKnown.length,
      weightedMeanMinutes: weightedMean(studyMinutes, studyKnown.map(weightOf)),
      medianBand: medianIdx === null ? null : (STUDY_BANDS[Math.round(medianIdx)] ?? null),
      categorical: categorical(reviews, (r) => r.weeklyStudyTime),
    },
    facts: {
      observedFormat: categorical(reviews, (r) => r.observedFormat),
      attendanceFrequency: categorical(reviews, (r) => r.attendanceFrequency),
      attendanceRequired: categorical(reviews, (r) => r.attendanceRequired),
      attendanceMethods: categorical(reviews, (r) => r.attendanceMethods),
      assignmentFrequency: categorical(reviews, (r) => r.assignmentFrequency),
      groupWorkFrequency: categorical(reviews, (r) => r.groupWorkFrequency),
      assessmentMethods: categorical(reviews, (r) => r.assessmentMethods),
      midtermExam: categorical(reviews, (r) => r.midtermExam),
      finalExam: categorical(reviews, (r) => r.finalExam),
      examFormats: categorical(reviews, (r) => r.examFormats),
      midtermMaterialPolicy: categorical(reviews, (r) => r.midtermMaterialPolicy),
      finalMaterialPolicy: categorical(reviews, (r) => r.finalMaterialPolicy),
    },
    grades: { n: gradeN, weighted: gradesWeighted, raw: gradesRaw },
    reviewIds: reviews.map((r) => r.id),
  };
}

export { median };
