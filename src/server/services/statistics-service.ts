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
 * - 削除・非公開時は直前スナップショットの構成から該当レビューを除いて即時再計算する。このとき前回の公開値との差には
 *   そのレビュー 1 件の寄与だけが現れ、個別レビューの一覧に出ない GPA 帯・獲得成績が分かるため（監査 STAT-04）、
 *   変更（追加・削除・編集）が PRIVACY_MIN_CELL_SIZE 件以上たまる定期更新まで、GPA 帯別の集計と成績分布を出さない（holdSensitive）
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
  editVersion: true,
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

/** 前回の完全な公開以降に反映を保留している変更の状態（INTERNAL 層の payload に保存） */
export interface HoldState {
  /** 公開値に反映済みだが、GPA 帯別・成績分布には出していない変更（削除・非公開・編集）の件数 */
  pendingChanges: number;
  /** 構成員の編集版数（次回の定期更新で編集の有無を判定する） */
  memberVersions: Record<string, number>;
}

export interface ComputedStats {
  internal: { overall: InternalAggregate; bySegment: Record<string, InternalAggregate> } & Partial<HoldState>;
  publicPayload: PublicStatisticsPayload & { gpaDifficultyCorrelation: number | null };
}

export function computeStats(
  reviews: StatReview[],
  scope: "OFFERING" | "COURSE_CROSS_YEAR",
  metadataQuality: number,
  now: Date,
  opts: { forceSuppress?: boolean; holdSensitive?: boolean } = {},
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
    holdSensitive: opts.holdSensitive,
  });
  return {
    internal: { overall, bySegment },
    publicPayload: {
      ...pub,
      // GPA 帯と難易度の相関も GPA 帯の情報を含むため、保留中は出さない
      gpaDifficultyCorrelation: pub.overall.available && !opts.holdSensitive ? gpaDifficultyCorrelation(reviews, t.minGroup) : null,
    },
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

interface RecomputeOptions {
  /** 指定時は直前スナップショットの構成員のみ（削除時の即時除外・定期更新の据え置き用） */
  memberIds?: string[];
  /** GPA 帯別・成績分布を出さない間の、保留中の変更件数（0 なら通常公開） */
  pendingChanges?: number;
}

function withHold(computed: ComputedStats, rows: { id: string; editVersion: number }[], pendingChanges: number): ComputedStats {
  computed.internal.pendingChanges = pendingChanges;
  computed.internal.memberVersions = Object.fromEntries(rows.map((r) => [r.id, r.editVersion]));
  return computed;
}

/** 開講クラス単位の再計算 */
export async function recomputeOffering(offeringId: string, now = new Date(), opts: RecomputeOptions = {}): Promise<void> {
  const { memberIds, pendingChanges = 0 } = opts;
  const db = getDb();
  const offering = await db.courseOffering.findUnique({ where: { id: offeringId }, select: { courseId: true, academicYear: true, metadataStatus: true } });
  if (!offering) return;
  const rows = await db.review.findMany({
    where: { offeringId, status: "PUBLISHED", ...(memberIds ? { id: { in: memberIds } } : {}) },
    select: reviewSelect,
  });
  const computed = withHold(
    computeStats(rows.map((r) => toStatReview(r, now)), "OFFERING", METADATA_QUALITY[offering.metadataStatus] ?? 0, now, {
      holdSensitive: pendingChanges > 0,
    }),
    rows,
    pendingChanges,
  );
  await persist("OFFERING", offeringId, offeringId, offering.courseId, offering.academicYear, computed, now);
}

/** 科目の年度横断集計（鮮度重みを適用。除外指定された開講クラスは含めない） */
export async function recomputeCourseCrossYear(courseId: string, now = new Date(), opts: RecomputeOptions = {}): Promise<void> {
  const { memberIds, pendingChanges = 0 } = opts;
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
  const computed = withHold(
    computeStats(rows.map((r) => toStatReview(r, now)), "COURSE_CROSS_YEAR", mq, now, {
      // 年度横断から公開中の開講クラス統計を差し引くと、非公開の少数レビュー（1〜minGroup−1 件）が逆算できる（監査 STAT-03）
      forceSuppress: hidden > 0 && hidden < minGroup,
      holdSensitive: pendingChanges > 0,
    }),
    rows,
    pendingChanges,
  );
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

async function previousSnapshot(
  scope: "OFFERING" | "COURSE_CROSS_YEAR",
  targetId: string,
): Promise<{ members: string[]; pendingChanges: number; memberVersions: Record<string, number> | null } | null> {
  const row = await getDb().courseStatistic.findUnique({
    where: { statKey: `${scope}:${targetId}:ALL:INTERNAL` },
    select: { payload: true },
  });
  const p = row?.payload as ({ overall?: { reviewIds?: string[] } } & Partial<HoldState>) | null;
  const ids = p?.overall?.reviewIds;
  if (!Array.isArray(ids)) return null;
  return {
    members: ids,
    pendingChanges: typeof p?.pendingChanges === "number" ? p.pendingChanges : 0,
    memberVersions: p?.memberVersions && typeof p.memberVersions === "object" ? p.memberVersions : null,
  };
}

async function previousMembers(scope: "OFFERING" | "COURSE_CROSS_YEAR", targetId: string): Promise<string[] | null> {
  return (await previousSnapshot(scope, targetId))?.members ?? null;
}

/**
 * レビューの削除・非公開時に呼ぶ。直前スナップショットの構成員から対象を除外して即時再計算する
 * （新規投稿は次回の定期スナップショットまで反映しない）。
 */
export async function removeReviewFromSnapshots(offeringId: string, courseId: string, reviewId: string, now = new Date()) {
  // 構成員でないレビュー（次回の定期更新を待っている新規投稿）は公開値に入っていないので再計算しない
  const off = await previousSnapshot("OFFERING", offeringId);
  if (off?.members.includes(reviewId)) {
    await recomputeOffering(offeringId, now, {
      memberIds: off.members.filter((id) => id !== reviewId),
      pendingChanges: off.pendingChanges + 1,
    });
  }
  const course = await previousSnapshot("COURSE_CROSS_YEAR", courseId);
  if (course?.members.includes(reviewId)) {
    await recomputeCourseCrossYear(courseId, now, {
      memberIds: course.members.filter((id) => id !== reviewId),
      pendingChanges: course.pendingChanges + 1,
    });
  }
}

/**
 * 定期更新で公開する構成員を決める。前回の公開値が見えていた場合、前回の完全な公開以降の変更
 * （新規投稿・編集・保留中の削除）が PRIVACY_MIN_CELL_SIZE 件未満なら、前回の構成員（現在も公開中のもの）のまま据え置く。
 * 1 件だけ増えた・変わった前後の公開値の差から、その 1 件の回答（成績区分・GPA 帯・難易度など）が分かるため（監査 STAT-02・STAT-04）。
 * 据え置き中に編集・削除が反映される場合は、GPA 帯別の集計と成績分布を出さない（pendingChanges > 0）。
 * 返り値の memberIds が undefined なら「現在の公開中レビュー全体で再計算する」。
 */
async function scheduledMembers(
  scope: "OFFERING" | "COURSE_CROSS_YEAR",
  targetId: string,
  current: { id: string; editVersion: number }[],
): Promise<RecomputeOptions> {
  const prev = await previousSnapshot(scope, targetId);
  if (!prev) return {};
  const pubRow = await getDb().courseStatistic.findUnique({
    where: { statKey: `${scope}:${targetId}:ALL:PUBLIC` },
    select: { payload: true },
  });
  const wasVisible = !!(pubRow?.payload as { overall?: { available?: boolean } } | null)?.overall?.available;
  if (!wasVisible) return {};
  const prevSet = new Set(prev.members);
  const added = current.filter((r) => !prevSet.has(r.id)).length;
  // 編集の判定には前回の版数が必要。版数を保存する前のスナップショットからの移行時は編集なしとみなす
  const edited = prev.memberVersions
    ? current.filter((r) => prevSet.has(r.id) && prev.memberVersions![r.id] !== undefined && prev.memberVersions![r.id] !== r.editVersion).length
    : 0;
  const changes = added + edited + prev.pendingChanges;
  if (changes === 0 || changes >= thresholds().minCell) return {};
  const currentIds = new Set(current.map((r) => r.id));
  return { memberIds: prev.members.filter((id) => currentIds.has(id)), pendingChanges: edited + prev.pendingChanges };
}

/** 定期更新と同じ規則（変更が少なければ据え置き）で開講クラスを再計算する。管理者の手動再計算もこれを使う */
export async function recomputeOfferingScheduled(offeringId: string, now = new Date()) {
  const current = await getDb().review.findMany({ where: { offeringId, status: "PUBLISHED" }, select: { id: true, editVersion: true } });
  await recomputeOffering(offeringId, now, await scheduledMembers("OFFERING", offeringId, current));
}

export async function recomputeCourseCrossYearScheduled(courseId: string, now = new Date()) {
  const current = await getDb().review.findMany({
    where: { status: "PUBLISHED", offering: { courseId, NOT: { metadata: { is: { excludeFromCrossYear: true } } } } },
    select: { id: true, editVersion: true },
  });
  await recomputeCourseCrossYear(courseId, now, await scheduledMembers("COURSE_CROSS_YEAR", courseId, current));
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
    await recomputeOfferingScheduled(id, now);
    const o = await db.courseOffering.findUnique({ where: { id }, select: { courseId: true } });
    if (o) courseIds.add(o.courseId);
  }
  for (const id of courseIds) await recomputeCourseCrossYearScheduled(id, now);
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
