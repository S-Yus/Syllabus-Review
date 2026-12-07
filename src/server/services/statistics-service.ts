import type { Prisma } from "@/generated/prisma/client";
import { DISPLAY_GPA_SEGMENTS, ORDINAL_GPA_BANDS } from "@/features/reviews/labels";
import { aggregate, type InternalAggregate, type StatReview } from "@/features/statistics/aggregate";
import { METADATA_QUALITY } from "@/features/statistics/completeness";
import { buildPublicStatistics, type PublicStatisticsPayload } from "@/features/statistics/public";
import { freshnessWeight } from "@/features/scoring/freshness";
import { spearman } from "@/features/scoring/stats";
import { getEnv } from "@/lib/config/env";
import { jstDate, jstDateString } from "@/lib/dates";
import { getDb } from "@/server/db/client";
import { logger } from "@/server/logger";
import { SETTING_KEYS, setSetting } from "@/server/repositories/settings-repository";

/**
 * 集計スナップショット。
 * - INTERNAL 層：抑制前の完全な集計と参照レビュー ID 集合（外れ値判定の参照データにも使用）
 * - PUBLIC 層：抑制済み DTO。公開 API はこの層のみを読む
 * - 原則として週 1 回更新（投稿直後の統計変化から個人の回答を推測されるリスクを軽減）。
 *   公開中の統計は、新規投稿が PRIVACY_MIN_CELL_SIZE 件以上たまるまで据え置く（scheduledMembers）
 * - 削除・非公開時は直前スナップショットの構成から該当レビューを除いて即時再計算する
 */

export const STATS_ALGORITHM_VERSION = "stats-1.0.0";

const reviewSelect = {
  id: true,
  offeringId: true,
  qualityScore: true,
  gpaBand: true,
  acquiredGrade: true,
  perceivedDifficulty: true,
  workloadRating: true,
  evaluationClarity: true,
  weeklyStudyTime: true,
  assignmentFrequency: true,
  observedFormat: true,
  attendanceFrequency: true,
  attendanceRequired: true,
  attendanceMethods: true,
  assessmentMethods: true,
  midtermExam: true,
  finalExam: true,
  examFormats: true,
  midtermMaterialPolicy: true,
  finalMaterialPolicy: true,
  groupWorkFrequency: true,
  offering: { select: { endDate: true } },
} satisfies Prisma.ReviewSelect;

type ReviewRow = Prisma.ReviewGetPayload<{ select: typeof reviewSelect }>;

function toStatReview(r: ReviewRow, now: Date): StatReview {
  return {
    id: r.id,
    qualityScore: r.qualityScore,
    freshness: freshnessWeight(r.offering.endDate, now),
    gpaBand: r.gpaBand,
    acquiredGrade: r.acquiredGrade,
    perceivedDifficulty: r.perceivedDifficulty,
    workloadRating: r.workloadRating,
    evaluationClarity: r.evaluationClarity,
    weeklyStudyTime: r.weeklyStudyTime,
    assignmentFrequency: r.assignmentFrequency,
    observedFormat: r.observedFormat,
    attendanceFrequency: r.attendanceFrequency,
    attendanceRequired: r.attendanceRequired,
    attendanceMethods: r.attendanceMethods,
    assessmentMethods: r.assessmentMethods,
    midtermExam: r.midtermExam,
    finalExam: r.finalExam,
    examFormats: r.examFormats,
    midtermMaterialPolicy: r.midtermMaterialPolicy,
    finalMaterialPolicy: r.finalMaterialPolicy,
    groupWorkFrequency: r.groupWorkFrequency,
  };
}

function thresholds() {
  const env = getEnv();
  return { minGroup: env.PRIVACY_MIN_GROUP_SIZE, minCell: env.PRIVACY_MIN_CELL_SIZE };
}

/** GPA 帯と難易度の Spearman 順位相関（記述統計。NO_GPA / UNDISCLOSED は除外） */
function gpaDifficultyCorrelation(reviews: StatReview[], minGroup: number): number | null {
  const pairs = reviews
    .map((r) => [ORDINAL_GPA_BANDS.indexOf(r.gpaBand as (typeof ORDINAL_GPA_BANDS)[number]), r.perceivedDifficulty] as const)
    .filter(([b, d]) => b >= 0 && d !== null) as [number, number][];
  if (pairs.length < minGroup * 2) return null;
  const rho = spearman(
    pairs.map((p) => p[0]),
    pairs.map((p) => p[1]),
  );
  return rho === null ? null : Math.round(rho * 100) / 100;
}

export interface ComputedStats {
  internal: { overall: InternalAggregate; bySegment: Record<string, InternalAggregate> };
  publicPayload: PublicStatisticsPayload & { gpaDifficultyCorrelation: number | null };
}

export function computeStats(
  reviews: StatReview[],
  scope: "OFFERING" | "COURSE_CROSS_YEAR",
  metadataQuality: number,
  now: Date,
  opts: { forceSuppress?: boolean } = {},
): ComputedStats {
  const t = thresholds();
  const overall = aggregate(reviews);
  const bySegment: Record<string, InternalAggregate> = {};
  for (const band of [...DISPLAY_GPA_SEGMENTS, "UNDISCLOSED"]) {
    const subset = reviews.filter((r) => r.gpaBand === band);
    if (subset.length > 0) bySegment[band] = aggregate(subset);
  }
  const pub = buildPublicStatistics({
    scope,
    overall,
    bySegment,
    metadataQuality,
    thresholds: t,
    calculatedDate: jstDateString(now),
    forceSuppress: opts.forceSuppress,
  });
  return {
    internal: { overall, bySegment },
    publicPayload: { ...pub, gpaDifficultyCorrelation: pub.overall.available ? gpaDifficultyCorrelation(reviews, t.minGroup) : null },
  };
}

async function upsertLayer(
  tx: Prisma.TransactionClient,
  args: {
    scope: "OFFERING" | "COURSE_CROSS_YEAR";
    layer: "INTERNAL" | "PUBLIC";
    targetId: string;
    offeringId: string | null;
    courseId: string;
    academicYear: number | null;
    agg: InternalAggregate;
    payload: unknown;
    privacyStatus: "PUBLISHED" | "SUPPRESSED";
    now: Date;
  },
) {
  const statKey = `${args.scope}:${args.targetId}:ALL:${args.layer}`;
  const existing = await tx.courseStatistic.findUnique({ where: { statKey }, select: { snapshotVersion: true } });
  const isPublic = args.layer === "PUBLIC";
  const pub = args.payload as PublicStatisticsPayload;
  const data = {
    scope: args.scope,
    layer: args.layer,
    offeringId: args.offeringId,
    courseId: args.courseId,
    academicYear: args.academicYear,
    gpaBand: null,
    // PUBLIC 層の数値カラムは抑制済みの値のみ（件数は区間表示のため 0 を格納し payload を正とする）
    reviewCount: isPublic ? 0 : args.agg.reviewCount,
    effectiveSampleSize: isPublic ? 0 : args.agg.effectiveSampleSize,
    weightedWorkload: isPublic ? (pub.overall.workload?.mean ?? null) : args.agg.workload.weightedMean,
    weightedDifficulty: isPublic ? (pub.overall.difficulty?.mean ?? null) : args.agg.difficulty.weightedMean,
    gradeDistribution: (isPublic ? pub.overall.grades : args.agg.grades) as Prisma.InputJsonValue,
    assessmentDistribution: (isPublic
      ? (pub.overall.facts?.assessmentMethods ?? null)
      : args.agg.facts.assessmentMethods) as unknown as Prisma.InputJsonValue,
    payload: args.payload as Prisma.InputJsonValue,
    snapshotVersion: (existing?.snapshotVersion ?? 0) + 1,
    calculatedDate: jstDate(args.now),
    privacyStatus: args.privacyStatus,
    algorithmVersion: STATS_ALGORITHM_VERSION,
  };
  await tx.courseStatistic.upsert({ where: { statKey }, update: data, create: { statKey, ...data } });
}

async function persist(
  scope: "OFFERING" | "COURSE_CROSS_YEAR",
  targetId: string,
  offeringId: string | null,
  courseId: string,
  academicYear: number | null,
  computed: ComputedStats,
  now: Date,
) {
  const db = getDb();
  await db.$transaction(async (tx) => {
    await upsertLayer(tx, {
      scope,
      layer: "INTERNAL",
      targetId,
      offeringId,
      courseId,
      academicYear,
      agg: computed.internal.overall,
      payload: computed.internal as unknown as Prisma.InputJsonValue,
      privacyStatus: "SUPPRESSED",
      now,
    });
    await upsertLayer(tx, {
      scope,
      layer: "PUBLIC",
      targetId,
      offeringId,
      courseId,
      academicYear,
      agg: computed.internal.overall,
      payload: computed.publicPayload,
      privacyStatus: computed.publicPayload.overall.available ? "PUBLISHED" : "SUPPRESSED",
      now,
    });
  });
}

/** 開講クラス単位の再計算。memberIds 指定時は直前スナップショットの構成員のみ（削除時の即時除外用） */
export async function recomputeOffering(offeringId: string, now = new Date(), memberIds?: string[]): Promise<void> {
  const db = getDb();
  const offering = await db.courseOffering.findUnique({ where: { id: offeringId }, select: { courseId: true, academicYear: true, metadataStatus: true } });
  if (!offering) return;
  const rows = await db.review.findMany({
    where: { offeringId, status: "PUBLISHED", ...(memberIds ? { id: { in: memberIds } } : {}) },
    select: reviewSelect,
  });
  const computed = computeStats(rows.map((r) => toStatReview(r, now)), "OFFERING", METADATA_QUALITY[offering.metadataStatus] ?? 0, now);
  await persist("OFFERING", offeringId, offeringId, offering.courseId, offering.academicYear, computed, now);
}

/** 科目の年度横断集計（鮮度重みを適用。除外指定された開講クラスは含めない） */
export async function recomputeCourseCrossYear(courseId: string, now = new Date(), memberIds?: string[]): Promise<void> {
  const db = getDb();
  const offerings = await db.courseOffering.findMany({
    where: { courseId },
    select: { id: true, metadataStatus: true, metadata: { select: { excludeFromCrossYear: true } } },
  });
  const included = offerings.filter((o) => !o.metadata?.excludeFromCrossYear);
  const rows = await db.review.findMany({
    where: {
      offeringId: { in: included.map((o) => o.id) },
      status: "PUBLISHED",
      ...(memberIds ? { id: { in: memberIds } } : {}),
    },
    select: reviewSelect,
  });
  const mq = included.length
    ? included.reduce((s, o) => s + (METADATA_QUALITY[o.metadataStatus] ?? 0), 0) / included.length
    : 0;
  const hidden = await hiddenFromOfferingStats(
    included.map((o) => o.id),
    rows.map((r) => r.id),
  );
  const minGroup = thresholds().minGroup;
  const computed = computeStats(rows.map((r) => toStatReview(r, now)), "COURSE_CROSS_YEAR", mq, now, {
    // 年度横断から公開中の開講クラス統計を差し引くと、非公開の少数レビュー（1〜minGroup−1 件）が逆算できる（監査 STAT-03）
    forceSuppress: hidden > 0 && hidden < minGroup,
  });
  await persist("COURSE_CROSS_YEAR", courseId, null, courseId, null, computed, now);
}

/**
 * 年度横断の構成員のうち、公開中の開講クラス統計に含まれないレビューの件数。
 * 開講クラスの統計を先に更新してから呼ぶこと（runStatisticsSnapshot・removeReviewFromSnapshots はその順で呼ぶ）。
 */
async function hiddenFromOfferingStats(offeringIds: string[], crossMemberIds: string[]): Promise<number> {
  if (crossMemberIds.length === 0) return 0;
  const rows = await getDb().courseStatistic.findMany({
    where: { scope: "OFFERING", offeringId: { in: offeringIds } },
    select: { layer: true, offeringId: true, payload: true },
  });
  const visibleOfferings = new Set(
    rows
      .filter((r) => r.layer === "PUBLIC" && (r.payload as { overall?: { available?: boolean } } | null)?.overall?.available)
      .map((r) => r.offeringId),
  );
  const visibleMembers = new Set<string>();
  for (const r of rows) {
    if (r.layer !== "INTERNAL" || !visibleOfferings.has(r.offeringId)) continue;
    const ids = (r.payload as { overall?: { reviewIds?: string[] } } | null)?.overall?.reviewIds;
    if (Array.isArray(ids)) for (const id of ids) visibleMembers.add(id);
  }
  return crossMemberIds.filter((id) => !visibleMembers.has(id)).length;
}

async function previousMembers(scope: "OFFERING" | "COURSE_CROSS_YEAR", targetId: string): Promise<string[] | null> {
  const row = await getDb().courseStatistic.findUnique({
    where: { statKey: `${scope}:${targetId}:ALL:INTERNAL` },
    select: { payload: true },
  });
  const ids = (row?.payload as { overall?: { reviewIds?: string[] } } | null)?.overall?.reviewIds;
  return Array.isArray(ids) ? ids : null;
}

/**
 * レビューの削除・非公開時に呼ぶ。直前スナップショットの構成員から対象を除外して即時再計算する
 * （新規投稿は次回の定期スナップショットまで反映しない）。
 */
export async function removeReviewFromSnapshots(offeringId: string, courseId: string, reviewId: string, now = new Date()) {
  const offMembers = await previousMembers("OFFERING", offeringId);
  if (offMembers) await recomputeOffering(offeringId, now, offMembers.filter((id) => id !== reviewId));
  const courseMembers = await previousMembers("COURSE_CROSS_YEAR", courseId);
  if (courseMembers) await recomputeCourseCrossYear(courseId, now, courseMembers.filter((id) => id !== reviewId));
}

/**
 * 定期更新で公開する構成員を決める。前回の公開値が見えていた場合、新規投稿が PRIVACY_MIN_CELL_SIZE 件
 * 未満なら前回の構成員（現在も公開中のもの）のまま据え置く。1 件だけ増えた前後の公開値の差から、
 * その 1 件の回答（成績区分・GPA 帯・難易度など）が分かるため（監査 STAT-02）。
 * 返り値 undefined は「現在の公開中レビュー全体で再計算する」。
 */
async function scheduledMembers(
  scope: "OFFERING" | "COURSE_CROSS_YEAR",
  targetId: string,
  currentIds: string[],
): Promise<string[] | undefined> {
  const prev = await previousMembers(scope, targetId);
  if (!prev) return undefined;
  const pubRow = await getDb().courseStatistic.findUnique({
    where: { statKey: `${scope}:${targetId}:ALL:PUBLIC` },
    select: { payload: true },
  });
  const wasVisible = !!(pubRow?.payload as { overall?: { available?: boolean } } | null)?.overall?.available;
  if (!wasVisible) return undefined;
  const prevSet = new Set(prev);
  const added = currentIds.filter((id) => !prevSet.has(id)).length;
  if (added === 0 || added >= thresholds().minCell) return undefined;
  const current = new Set(currentIds);
  return prev.filter((id) => current.has(id));
}

/** 定期スナップショット（週 1 回）：レビューが存在する、または過去に集計した全開講クラス・科目 */
export async function runStatisticsSnapshot(now = new Date()): Promise<{ offerings: number; courses: number }> {
  const db = getDb();
  const [withReviews, withStats] = await Promise.all([
    db.review.groupBy({ by: ["offeringId"] }),
    db.courseStatistic.findMany({ where: { scope: "OFFERING", layer: "INTERNAL" }, select: { offeringId: true } }),
  ]);
  const offeringIds = new Set<string>([
    ...withReviews.map((r) => r.offeringId),
    ...withStats.map((s) => s.offeringId).filter((x): x is string => !!x),
  ]);
  const courseIds = new Set<string>();
  for (const id of offeringIds) {
    const current = await db.review.findMany({ where: { offeringId: id, status: "PUBLISHED" }, select: { id: true } });
    await recomputeOffering(id, now, await scheduledMembers("OFFERING", id, current.map((r) => r.id)));
    const o = await db.courseOffering.findUnique({ where: { id }, select: { courseId: true } });
    if (o) courseIds.add(o.courseId);
  }
  for (const id of courseIds) {
    const current = await db.review.findMany({
      where: { status: "PUBLISHED", offering: { courseId: id, NOT: { metadata: { is: { excludeFromCrossYear: true } } } } },
      select: { id: true },
    });
    await recomputeCourseCrossYear(id, now, await scheduledMembers("COURSE_CROSS_YEAR", id, current.map((r) => r.id)));
  }
  await setSetting(SETTING_KEYS.lastStatisticsRun, { date: jstDateString(now), offerings: offeringIds.size, courses: courseIds.size });
  logger.info("job.statistics_snapshot", { job: "statistics", processed: offeringIds.size, count: courseIds.size });
  return { offerings: offeringIds.size, courses: courseIds.size };
}

export async function getPublicOfferingStatistics(offeringId: string) {
  const row = await getDb().courseStatistic.findUnique({
    where: { statKey: `OFFERING:${offeringId}:ALL:PUBLIC` },
    select: { payload: true },
  });
  return (row?.payload as (PublicStatisticsPayload & { gpaDifficultyCorrelation: number | null }) | undefined) ?? null;
}

export async function getPublicCourseStatistics(courseId: string) {
  const row = await getDb().courseStatistic.findUnique({
    where: { statKey: `COURSE_CROSS_YEAR:${courseId}:ALL:PUBLIC` },
    select: { payload: true },
  });
  return (row?.payload as (PublicStatisticsPayload & { gpaDifficultyCorrelation: number | null }) | undefined) ?? null;
}

/** 外れ値判定の参照データ：直前の INTERNAL スナップショットに含まれる、現在も公開中のレビュー */
export async function referenceReviewIds(offeringId: string): Promise<string[]> {
  return (await previousMembers("OFFERING", offeringId)) ?? [];
}
