import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import rateLimits from "@config/rate-limits.json";
import { Prisma } from "@/generated/prisma/client";
import { isTermAccepting, termCloseDate } from "@/features/credentials/terms";
import { REVIEW_SCHEMA_VERSION, type CreateReviewInput, type ReviewFields, type UpdateReviewInput } from "@/features/reviews/schema";
import { normalizeForDuplicate } from "@/features/reviews/text";
import { enforceCommentModeration, moderationRecord } from "@/server/moderation/gate";
import { scoreReview, minutesOf, SCORING_VERSION, type ScoringContext } from "@/features/scoring";
import { BLOCKING_MESSAGES } from "@/features/scoring/detectors/content-safety";
import type { RatingCounts } from "@/features/scoring/detectors/cohort";
import { freshnessWeight } from "@/features/scoring/freshness";
import { scoringConfig } from "@/features/scoring/config";
import { getEnv } from "@/lib/config/env";
import { constantTimeEqual, hmacHex, randomToken } from "@/lib/crypto";
import { addDays, dateOnly, jstDate, jstDateString } from "@/lib/dates";
import { AppError, Errors } from "@/lib/errors";
import { getDb } from "@/server/db/client";
import { withRedis } from "@/server/redis/client";
import { RedisKeys, TTL } from "@/server/redis/keys";
import { consumeRateLimits } from "@/server/redis/rate-limit";
import { isSubmissionsPaused } from "@/server/repositories/settings-repository";
import { termOfOffering, verifyReviewCredential } from "./credential-service";
import { MASKABLE_SINGLE_FIELDS, type PublicReviewDto } from "./dto";
import type { SessionData } from "./session-service";
import { referenceReviewIds, removeReviewFromSnapshots } from "./statistics-service";

/**
 * レビュー投稿・編集・削除。
 * 匿名性の要点：
 *  - レビューに投稿者 ID・セッション ID・メールを保存しない
 *  - 重複投稿防止は匿名の投稿権（Semaphore v4）の開講クラス別 nullifier（review_id と結合しない別テーブル。D-26）
 *  - 編集・削除はレビューごとに独立した 256bit 管理用シークレット（サーバーは HMAC のみ保持）
 */

export function receiptHash(secret: string): string {
  return hmacHex(getEnv().REVIEW_RECEIPT_SECRET, "review-receipt-v1", [secret]);
}

// --- Form session --------------------------------------------------------------

interface FormState {
  offeringId: string;
  sid: string;
  startedAt: number;
  renewed: boolean;
}

export async function startFormSession(session: SessionData, offeringId: string, renew: boolean, now = Date.now()) {
  const limit = await consumeRateLimits([{ scope: "form", subject: session.sid, rules: rateLimits.formSession.perSession }]);
  if (!limit.allowed) throw Errors.rateLimited(limit.retryAfterSeconds);
  const offering = await getDb().courseOffering.findUnique({ where: { id: offeringId }, select: { id: true, endDate: true } });
  if (!offering) throw Errors.notFound("開講クラス");
  const formId = randomToken(16);
  const state: FormState = { offeringId, sid: session.sid, startedAt: now, renewed: renew };
  await withRedis((r) => r.set(RedisKeys.formSession(formId), JSON.stringify(state), "EX", TTL.formSeconds));
  const credentialTerm = termOfOffering(offering);
  return {
    formId,
    expiresInSeconds: TTL.formSeconds,
    credentialTerm,
    acceptingUntil: termCloseDate(credentialTerm),
    accepting: isTermAccepting(credentialTerm, jstDateString(new Date(now))),
  };
}

// --- Idempotent result cache (encrypted with client nonce) ---------------------

function nonceKey(nonce: string) {
  return createHash("sha256").update(`form-result-v1:${nonce}`).digest();
}
function encryptResult(nonce: string, plaintext: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", nonceKey(nonce), iv);
  const enc = Buffer.concat([c.update(plaintext, "utf8"), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), enc]).toString("base64url");
}
function decryptResult(nonce: string, data: string): string | null {
  try {
    const buf = Buffer.from(data, "base64url");
    const d = createDecipheriv("aes-256-gcm", nonceKey(nonce), buf.subarray(0, 12));
    d.setAuthTag(buf.subarray(12, 28));
    return Buffer.concat([d.update(buf.subarray(28)), d.final()]).toString("utf8");
  } catch {
    return null;
  }
}

export interface CreateReviewResult {
  reviewId: string;
  managementSecret: string;
  status: string;
  commentStatus: string | null;
  pendingReasons: string[];
}

// --- Scoring context ------------------------------------------------------------

const emptyCounts = (): RatingCounts => [0, 0, 0, 0, 0];

async function buildScoringContext(
  offering: {
    id: string;
    metadataStatus: "VERIFIED" | "UNVERIFIED" | "STALE" | "CONFLICT";
    campus: string;
    officialFormat: string | null;
    gradeReleaseDate: Date | null;
    schedules: { dayOfWeek: string; period: number | null }[];
  },
  behavior: ScoringContext["behavior"],
  candidate: { difficulty: number | null; gpaBand: string },
  now: Date,
  excludeReviewId?: string,
): Promise<ScoringContext> {
  const db = getDb();
  const refIds = (await referenceReviewIds(offering.id)).filter((id) => id !== excludeReviewId);
  const refRows = refIds.length
    ? await db.review.findMany({
        where: { id: { in: refIds }, status: "PUBLISHED" },
        select: {
          qualityScore: true,
          weeklyStudyTime: true,
          assignmentTime: true,
          perceivedDifficulty: true,
          workloadRating: true,
          gpaBand: true,
          offering: { select: { endDate: true } },
        },
      })
    : [];
  const refSet = new Set(refIds);
  const recentRows = await db.review.findMany({
    where: { offeringId: offering.id, status: { in: ["PUBLISHED", "PENDING"] }, ...(excludeReviewId ? { id: { not: excludeReviewId } } : {}) },
    select: { id: true, perceivedDifficulty: true, gpaBand: true },
  });

  const baselineOverall = emptyCounts();
  const baselineByBand: Record<string, RatingCounts> = {};
  for (const r of refRows) {
    if (r.perceivedDifficulty === null) continue;
    baselineOverall[r.perceivedDifficulty - 1]! += 1;
    (baselineByBand[r.gpaBand] ??= emptyCounts())[r.perceivedDifficulty - 1]! += 1;
  }
  const recentOverall = emptyCounts();
  const recentByBand: Record<string, RatingCounts> = {};
  for (const r of recentRows) {
    if (refSet.has(r.id) || r.perceivedDifficulty === null) continue;
    recentOverall[r.perceivedDifficulty - 1]! += 1;
    (recentByBand[r.gpaBand] ??= emptyCounts())[r.perceivedDifficulty - 1]! += 1;
  }
  if (candidate.difficulty !== null) {
    recentOverall[candidate.difficulty - 1]! += 1;
    (recentByBand[candidate.gpaBand] ??= emptyCounts())[candidate.difficulty - 1]! += 1;
  }

  const today = jstDate(now);
  const since = addDays(today, -scoringConfig.duplicate.crossOfferingWindowDays);
  const [sameComments, otherComments] = await Promise.all([
    db.review.findMany({
      where: { offeringId: offering.id, comment: { not: null }, ...(excludeReviewId ? { id: { not: excludeReviewId } } : {}) },
      select: { comment: true },
      take: 2000,
    }),
    db.review.findMany({
      where: { offeringId: { not: offering.id }, comment: { not: null }, createdDate: { gte: since } },
      select: { comment: true },
      take: 2000,
    }),
  ]);

  return {
    offering: {
      metadataStatus: offering.metadataStatus,
      campus: offering.campus,
      officialFormat: offering.officialFormat,
      schedules: offering.schedules,
    },
    internal: {
      verifiedGradeReleaseDate: offering.metadataStatus === "VERIFIED" ? dateOnly(offering.gradeReleaseDate) : null,
      today: jstDateString(now),
    },
    reference: {
      weights: refRows.map((r) => (r.qualityScore / 100) * freshnessWeight(r.offering.endDate, now)),
      weeklyStudyMinutes: refRows.map((r) => minutesOf(r.weeklyStudyTime)).filter((x): x is number => x !== null),
      assignmentMinutes: refRows.map((r) => minutesOf(r.assignmentTime)).filter((x): x is number => x !== null),
      difficulty: refRows.map((r) => r.perceivedDifficulty).filter((x): x is number => x !== null),
      workload: refRows.map((r) => r.workloadRating).filter((x): x is number => x !== null),
    },
    cohort: { baselineOverall, recentOverall, baselineByBand, recentByBand },
    behavior,
    duplicates: {
      sameOffering: sameComments.map((c) => normalizeForDuplicate(c.comment!)),
      otherOfferingsRecent: otherComments.map((c) => normalizeForDuplicate(c.comment!)),
    },
  };
}

function assertGradeAllowed(gradingScheme: string, grade: string) {
  if (gradingScheme === "PASS_FAIL" && ["S", "A", "B", "C", "D", "F"].includes(grade)) {
    throw Errors.validation([{ path: "acquiredGrade", message: "この科目は合否判定のため、S〜Fの成績は選択できません" }]);
  }
}

function reviewData(f: ReviewFields) {
  return {
    gpaBand: f.gpaBand,
    acquiredGrade: f.acquiredGrade,
    enrollmentStatus: f.enrollmentStatus,
    gradingStatus: f.gradingStatus,
    observedFormat: f.observedFormat,
    attendanceFrequency: f.attendanceFrequency,
    attendanceMethods: f.attendanceMethods,
    attendanceRequired: f.attendanceRequired,
    weeklyStudyTime: f.weeklyStudyTime,
    assignmentFrequency: f.assignmentFrequency,
    assignmentTime: f.assignmentTime,
    reportCount: f.reportCount,
    groupWorkFrequency: f.groupWorkFrequency,
    presentationCount: f.presentationCount,
    workloadRating: f.workloadRating,
    perceivedDifficulty: f.perceivedDifficulty,
    assessmentMethods: f.assessmentMethods,
    midtermExam: f.midtermExam,
    finalExam: f.finalExam,
    examFormats: f.examFormats,
    midtermMaterialPolicy: f.midtermMaterialPolicy,
    finalMaterialPolicy: f.finalMaterialPolicy,
    assessmentWeights: f.assessmentWeights ?? Prisma.DbNull,
    assessmentWeightsExact: f.assessmentWeightsExact,
    evaluationClarity: f.evaluationClarity,
    comment: f.comment,
  };
}

function blockedError(reasons: string[]) {
  return new AppError(
    "CONTENT_REJECTED",
    422,
    "自由記述に投稿できない内容が含まれています。修正してください。",
    reasons.map((r) => ({ path: "comment", code: r, message: BLOCKING_MESSAGES[r as keyof typeof BLOCKING_MESSAGES] ?? r })),
  );
}

async function loadOfferingForReview(offeringId: string) {
  const offering = await getDb().courseOffering.findUnique({
    where: { id: offeringId },
    include: { schedules: { select: { dayOfWeek: true, period: true } }, course: { select: { id: true } } },
  });
  if (!offering) throw Errors.validation([{ path: "offeringId", message: "存在しない開講クラスです" }]);
  return offering;
}

// --- Create ---------------------------------------------------------------------

export async function createReview(session: SessionData, input: CreateReviewInput, now = new Date()): Promise<CreateReviewResult> {
  if (await isSubmissionsPaused()) {
    throw new AppError("SUBMISSIONS_PAUSED", 503, "現在、レビュー投稿を一時停止しています。");
  }

  // 冪等性：同じフォームの再送（通信タイムアウト・二重クリック）には同じ結果を返す
  const cached = await withRedis((r) => r.get(RedisKeys.formResult(input.formId)));
  if (cached) {
    const plain = decryptResult(input.clientNonce, cached);
    if (plain) return JSON.parse(plain) as CreateReviewResult;
    throw new AppError("DUPLICATE_REVIEW", 409, "この開講クラスには既にレビューを投稿しています。");
  }

  const formRaw = await withRedis((r) => r.get(RedisKeys.formSession(input.formId)));
  if (!formRaw) throw new AppError("FORM_EXPIRED", 409, "入力フォームの有効期限が切れました。もう一度送信してください。");
  const form = JSON.parse(formRaw) as FormState;
  if (form.sid !== session.sid || form.offeringId !== input.offeringId) throw Errors.forbidden();

  const limit = await consumeRateLimits([{ scope: "review", subject: session.sid, rules: rateLimits.reviewCreate.perSession }]);
  if (!limit.allowed) throw Errors.rateLimited(limit.retryAfterSeconds);

  const offering = await loadOfferingForReview(input.offeringId);
  const today = jstDate(now);
  if (offering.startDate > today) {
    throw Errors.validation([{ path: "offeringId", message: "まだ開講していない講義にはレビューできません" }]);
  }
  assertGradeAllowed(offering.gradingScheme, input.acquiredGrade);

  const db = getDb();
  // 匿名の投稿権の証明を検証し、開講クラス別の nullifier を得る（commitment・発行記録・メールとは結び付かない）
  const { nullifier, keyExpiresDate } = await verifyReviewCredential(
    { offeringId: offering.id, endDate: offering.endDate, formId: input.formId, credential: input.credential },
    now,
  );
  const existingKey = await db.reviewSubmissionKey.findUnique({
    where: { offeringId_nullifierHash: { offeringId: offering.id, nullifierHash: nullifier } },
  });
  if (existingKey) throw new AppError("DUPLICATE_REVIEW", 409, "この開講クラスには既にレビューを投稿しています。");

  // 行動シグナル（Redis 上の揮発データのみ。永続保存しない）
  const hourEpoch = Math.floor(now.getTime() / 3600_000);
  // 投稿集中の件数は「成功した投稿」のみ数える。拒否された送信まで数えると、攻撃者が拒否される送信を
  // 繰り返すだけで同じ時間帯の正当な投稿に集中フラグを付けられる（監査 ABUSE-03）。ここでは参照のみ、加算は登録成功後
  const burstKey = RedisKeys.offeringBurst(offering.id, hourEpoch);
  const [lastSubRaw, burst] = await withRedis(async (r) => {
    const res = await r.multi().get(RedisKeys.lastSubmission(session.sid)).get(burstKey).exec();
    return [res?.[0]?.[1] as string | null, Number(res?.[1]?.[1] ?? 0) + 1] as const;
  });
  const behavior = {
    inputDurationSeconds: form.renewed ? null : Math.max(0, (now.getTime() - form.startedAt) / 1000),
    secondsSinceLastSubmission: lastSubRaw ? (now.getTime() - Number(lastSubRaw)) / 1000 : null,
    offeringSubmissionsLastHour: burst,
  };

  const ctx = await buildScoringContext(offering, behavior, { difficulty: input.perceivedDifficulty, gpaBand: input.gpaBand }, now);
  const outcome = scoreReview(input, ctx);
  if (outcome.kind === "blocked") throw blockedError(outcome.reasons);
  const { decision } = outcome;
  // 自由記述の自動確認（品質スコア・構造化データには影響させない。自由記述の公開状態だけに使う）
  const gate = input.comment !== null ? await enforceCommentModeration(session, input.comment, input.commentHumanReviewRequested) : null;
  const commentStatus = gate?.holdComment && decision.commentStatus === "APPROVED" ? "PENDING" : decision.commentStatus;

  const managementSecret = randomToken(32);
  const reviewId = crypto.randomUUID();
  try {
    await db.$transaction(async (tx) => {
      // レビュー登録と重複投稿防止キー登録は同一トランザクション。キーは review_id を持たない
      await tx.reviewSubmissionKey.create({
        data: { offeringId: offering.id, nullifierHash: nullifier, expiresDate: keyExpiresDate },
      });
      await tx.review.create({
        data: {
          id: reviewId,
          offeringId: offering.id,
          ...reviewData(input),
          commentStatus,
          schemaVersion: REVIEW_SCHEMA_VERSION,
          status: decision.status,
          qualityScore: decision.qualityScore,
          scoringVersion: SCORING_VERSION,
          metadataVersion: offering.metadataVersion,
          createdDate: today,
          updatedDate: today,
          flags: {
            create: decision.flags.map((f) => ({
              flagType: f.flagType,
              severity: f.severity,
              reasonCode: f.reasonCode,
              penalty: f.penalty,
              detectorVersion: f.detectorVersion,
            })),
          },
          receipt: { create: { receiptHash: receiptHash(managementSecret) } },
          ...(gate ? { commentModeration: { create: moderationRecord(gate) } } : {}),
        },
      });
    });
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") {
      throw new AppError("DUPLICATE_REVIEW", 409, "この開講クラスには既にレビューを投稿しています。");
    }
    throw e;
  }

  const result: CreateReviewResult = {
    reviewId,
    managementSecret,
    status: decision.status,
    commentStatus,
    pendingReasons: decision.reasons,
  };
  await withRedis((r) =>
    r
      .multi()
      .set(RedisKeys.formResult(input.formId), encryptResult(input.clientNonce, JSON.stringify(result)), "EX", TTL.formResultSeconds)
      .del(RedisKeys.formSession(input.formId))
      .set(RedisKeys.lastSubmission(session.sid), String(now.getTime()), "EX", TTL.lastSubmissionSeconds)
      .incr(burstKey)
      .expire(burstKey, TTL.burstSeconds)
      .exec(),
  );
  return result;
}

// --- Ownership verification -----------------------------------------------------

async function loadOwnedReview(reviewId: string, secret: string) {
  const review = await getDb().review.findUnique({
    where: { id: reviewId },
    include: { receipt: true, flags: { where: { resolutionStatus: "OPEN" } }, offering: { include: { course: true, schedules: true } } },
  });
  // 存在しない・シークレット不一致は同じ応答（IDOR 対策・存在確認の防止）
  const ok = !!review && !!review.receipt && !review.receipt.revoked && constantTimeEqual(review.receipt.receiptHash, receiptHash(secret));
  if (!ok || review!.status === "DELETED") throw new AppError("FORBIDDEN", 403, "レビューIDまたは管理用シークレットが正しくありません。");
  return review!;
}

const REASON_TEXT: Record<string, string> = {
  LOW_QUALITY_SCORE: "自動判定で確認が必要と判断されたため、管理者の審査を待っています。",
  HELD_FOR_REVIEW: "内容の確認が必要なため、管理者の審査を待っています。",
  COMMENT_NEEDS_REVIEW: "自由記述に確認が必要な表現が含まれる可能性があります。",
  GRADE_BEFORE_RELEASE: "成績公開日より前に確定成績が入力されています。成績公開後に内容をご確認ください。",
  DAY_MISMATCH: "入力された曜日が登録されている時間割と一致しません。",
  PERIOD_MISMATCH: "入力された時限が登録されている時間割と一致しません。",
  CAMPUS_MISMATCH: "入力されたキャンパスが登録情報と一致しません。",
  USER_REPORT: "利用者からの通報があり、確認中です。",
};

export function describeReasons(codes: string[]): string[] {
  const out = new Set<string>();
  for (const c of codes) {
    if (REASON_TEXT[c]) out.add(REASON_TEXT[c]!);
    else if (c.startsWith("NG_WORD")) out.add(REASON_TEXT.COMMENT_NEEDS_REVIEW!);
    else if (c.includes("CONTRADICTION") || c.endsWith("_BUT_GRADED") || c.includes("_BUT_")) out.add("回答内容の一部に食い違いがある可能性があります。");
    else if (c.includes("DUPLICATE") || c.includes("SIMILAR")) out.add("他のレビューと非常に似た文章が含まれています。");
  }
  return [...out];
}

export async function getOwnReviewStatus(reviewId: string, secret: string, session: SessionData) {
  const limit = await consumeRateLimits([{ scope: "manage", subject: session.sid, rules: rateLimits.reviewManage.perSession }]);
  if (!limit.allowed) throw Errors.rateLimited(limit.retryAfterSeconds);
  const r = await loadOwnedReview(reviewId, secret);
  const codes = r.flags.filter((f) => f.severity !== "INFO").map((f) => (f.flagType === "USER_REPORT" ? "USER_REPORT" : f.reasonCode));
  if (r.status === "PENDING" && r.qualityScore < scoringConfig.publication.publishMin) codes.push("LOW_QUALITY_SCORE");
  return {
    review: {
      id: r.id,
      offeringId: r.offeringId,
      courseId: r.offering.courseId,
      courseName: r.offering.course.nameJa,
      courseCode: r.offering.course.courseCode,
      gradingScheme: r.offering.gradingScheme,
      academicYear: r.offering.academicYear,
      semester: r.offering.semester,
      sectionCode: r.offering.sectionCode,
      ...ownFields(r),
      status: r.status,
      commentStatus: r.commentStatus,
      editVersion: r.editVersion,
      createdDate: dateOnly(r.createdDate),
      updatedDate: dateOnly(r.updatedDate),
    },
    pendingReasons: describeReasons(codes),
  };
}

function ownFields(r: Prisma.ReviewGetPayload<object>): Omit<ReviewFields, "claimedDay" | "claimedPeriod" | "claimedCampus"> {
  return {
    gpaBand: r.gpaBand,
    acquiredGrade: r.acquiredGrade,
    enrollmentStatus: r.enrollmentStatus,
    gradingStatus: r.gradingStatus,
    observedFormat: r.observedFormat,
    attendanceFrequency: r.attendanceFrequency,
    attendanceMethods: r.attendanceMethods,
    attendanceRequired: r.attendanceRequired,
    weeklyStudyTime: r.weeklyStudyTime,
    assignmentFrequency: r.assignmentFrequency,
    assignmentTime: r.assignmentTime,
    reportCount: r.reportCount,
    groupWorkFrequency: r.groupWorkFrequency,
    presentationCount: r.presentationCount,
    workloadRating: r.workloadRating,
    perceivedDifficulty: r.perceivedDifficulty,
    assessmentMethods: r.assessmentMethods,
    midtermExam: r.midtermExam,
    finalExam: r.finalExam,
    examFormats: r.examFormats,
    midtermMaterialPolicy: r.midtermMaterialPolicy,
    finalMaterialPolicy: r.finalMaterialPolicy,
    assessmentWeights: (r.assessmentWeights as Record<string, number> | null) ?? null,
    assessmentWeightsExact: r.assessmentWeightsExact,
    evaluationClarity: r.evaluationClarity,
    comment: r.comment,
  } as Omit<ReviewFields, "claimedDay" | "claimedPeriod" | "claimedCampus">;
}

// --- Update ---------------------------------------------------------------------

/**
 * 編集時の行動シグナル。投稿時に付いた行動フラグ（未解決のもの）を引き継ぐ。編集のたびに行動シグナルを
 * 「不明」に戻すと、短時間入力・連続投稿・投稿集中の減点を編集だけで外せるため（監査 ABUSE-02）。
 * 正確な入力時間は保存していないので、理由コードからしきい値内の代表値を復元する。
 */
function behaviorFromStoredFlags(flags: { flagType: string; reasonCode: string }[]): ScoringContext["behavior"] {
  const b = scoringConfig.behavior;
  const has = (code: string) => flags.some((f) => f.reasonCode === code);
  let inputDurationSeconds: number | null = null;
  if (has("INPUT_UNDER_5S")) inputDurationSeconds = 0;
  else if (has("INPUT_5_TO_15S")) inputDurationSeconds = b.shortInputSeconds;
  return {
    inputDurationSeconds,
    secondsSinceLastSubmission: has("SESSION_RAPID_SUBMISSION") ? 0 : null,
    offeringSubmissionsLastHour: has("OFFERING_SUBMISSION_BURST") ? b.offeringBurstPerHour : 0,
  };
}

export async function updateReview(session: SessionData, reviewId: string, input: UpdateReviewInput, now = new Date()) {
  const limit = await consumeRateLimits([{ scope: "edit", subject: session.sid, rules: rateLimits.reviewEdit.perSession }]);
  if (!limit.allowed) throw Errors.rateLimited(limit.retryAfterSeconds);
  const existing = await loadOwnedReview(reviewId, input.managementSecret);
  if (existing.editVersion !== input.editVersion) {
    throw new AppError("EDIT_CONFLICT", 409, "レビューが別の操作で更新されています。最新の内容を読み込み直してください。");
  }
  const offering = existing.offering;
  assertGradeAllowed(offering.gradingScheme, input.acquiredGrade);

  const ctx = await buildScoringContext(
    offering,
    behaviorFromStoredFlags(existing.flags),
    { difficulty: input.perceivedDifficulty, gpaBand: input.gpaBand },
    now,
    existing.id,
  );
  const outcome = scoreReview(input, ctx);
  if (outcome.kind === "blocked") throw blockedError(outcome.reasons);
  const d = outcome.decision;

  // 管理者が非公開・不承認にしたレビューは編集で自動的に再公開しない
  let status = d.status;
  if (existing.status === "HIDDEN" || existing.status === "REJECTED") status = "PENDING";
  // 自由記述が変わらず既に審査済みなら審査結果を維持（ただし新たな要審査フラグがあれば保留）
  let commentStatus = d.commentStatus;
  if (input.comment !== null && input.comment === existing.comment && existing.commentStatus && d.commentStatus === "PENDING") {
    const newContentFlags = d.flags.some((f) => ["HARASSMENT", "EXAM_CONTENT_RISK", "COPYRIGHT_RISK"].includes(f.flagType));
    if (!newContentFlags) commentStatus = existing.commentStatus;
  }
  // 自由記述が変わったときだけ再監査する（変わらなければ既存の監査結果と審査状態を維持）
  const commentChanged = input.comment !== existing.comment;
  const gate = commentChanged && input.comment !== null ? await enforceCommentModeration(session, input.comment, input.commentHumanReviewRequested) : null;
  if (gate?.holdComment && commentStatus === "APPROVED") commentStatus = "PENDING";

  const db = getDb();
  const updated = await db.$transaction(async (tx) => {
    const res = await tx.review.updateMany({
      where: { id: existing.id, editVersion: input.editVersion },
      data: {
        ...reviewData(input),
        commentStatus,
        status,
        qualityScore: d.qualityScore,
        scoringVersion: SCORING_VERSION,
        metadataVersion: offering.metadataVersion,
        updatedDate: jstDate(now),
        editVersion: { increment: 1 },
      },
    });
    if (res.count !== 1) return false;
    if (gate) {
      const rec = moderationRecord(gate);
      await tx.commentModeration.upsert({
        where: { reviewId: existing.id },
        create: { reviewId: existing.id, ...rec },
        // 本文が変わったので以前の管理者訂正は無効
        update: { ...rec, adminVerdict: null, adminDecision: null, adminCategories: [] },
      });
    } else if (commentChanged) {
      await tx.commentModeration.deleteMany({ where: { reviewId: existing.id } });
    }
    await tx.reviewFlag.deleteMany({ where: { reviewId: existing.id, flagType: { not: "USER_REPORT" }, resolutionStatus: "OPEN" } });
    if (d.flags.length) {
      await tx.reviewFlag.createMany({
        data: d.flags.map((f) => ({
          reviewId: existing.id,
          flagType: f.flagType,
          severity: f.severity,
          reasonCode: f.reasonCode,
          penalty: f.penalty,
          detectorVersion: f.detectorVersion,
        })),
      });
    }
    return true;
  });
  if (!updated) throw new AppError("EDIT_CONFLICT", 409, "レビューが別の操作で更新されています。最新の内容を読み込み直してください。");
  if (existing.status === "PUBLISHED" && status !== "PUBLISHED") {
    await removeReviewFromSnapshots(existing.offeringId, offering.courseId, existing.id, now);
  }
  return { status, commentStatus, editVersion: input.editVersion + 1, pendingReasons: describeReasons(d.reasons) };
}

// --- Delete ---------------------------------------------------------------------

export async function deleteReview(session: SessionData, reviewId: string, secret: string, now = new Date()) {
  const limit = await consumeRateLimits([{ scope: "edit", subject: session.sid, rules: rateLimits.reviewEdit.perSession }]);
  if (!limit.allowed) throw Errors.rateLimited(limit.retryAfterSeconds);
  const existing = await loadOwnedReview(reviewId, secret);
  await hardDeleteReview(existing.id, existing.offeringId, existing.offering.courseId, now);
  return { deleted: true };
}

/**
 * レビューを運用 DB から削除し、公開スナップショットから即時除外する。
 * 重複投稿防止キー（review_id を持たない）は有効期限まで残る。
 */
export async function hardDeleteReview(reviewId: string, offeringId: string, courseId: string, now = new Date()) {
  await getDb().review.delete({ where: { id: reviewId } });
  await removeReviewFromSnapshots(offeringId, courseId, reviewId, now);
}

// --- Public listing -------------------------------------------------------------

export async function listPublicReviews(offeringId: string, page: number, pageSize: number) {
  const db = getDb();
  const env = getEnv();
  const pageSizeClamped = Math.min(Math.max(pageSize, 1), 50);
  const offering = await db.courseOffering.findUnique({ where: { id: offeringId }, select: { academicYear: true } });
  if (!offering) throw Errors.notFound("開講クラス");
  // 一覧は直前の統計スナップショットの構成員（現在も公開中のもの）のみ。新規投稿は次回の定期更新まで出さない。
  // 投稿直後に一覧へ出ると、一覧を監視する利用者・運営者に投稿時刻が分かるため（監査 ANON-03）。
  const members = await referenceReviewIds(offeringId);
  const total = members.length
    ? await db.review.count({ where: { offeringId, status: "PUBLISHED", id: { in: members } } })
    : 0;
  // 十分な投稿数がある開講クラスのみ個別レビューを公開する
  if (total < env.PRIVACY_MIN_GROUP_SIZE) {
    return { available: false as const, reason: "INSUFFICIENT_DATA" as const, items: [], page: 1, totalPages: 0 };
  }
  const all = await db.review.findMany({
    where: { offeringId, status: "PUBLISHED", id: { in: members } },
    // ランダム UUID 順（投稿時刻順に並べない）
    orderBy: { id: "asc" },
    select: {
      id: true,
      observedFormat: true,
      attendanceFrequency: true,
      attendanceMethods: true,
      attendanceRequired: true,
      weeklyStudyTime: true,
      assignmentFrequency: true,
      assignmentTime: true,
      groupWorkFrequency: true,
      assessmentMethods: true,
      midtermExam: true,
      finalExam: true,
      examFormats: true,
      midtermMaterialPolicy: true,
      finalMaterialPolicy: true,
      perceivedDifficulty: true,
      workloadRating: true,
      evaluationClarity: true,
      comment: true,
      commentStatus: true,
    },
  });
  // 希少な回答値（同一講義内で 2 件未満）は個別表示を抑制する
  const freq: Record<string, Record<string, number>> = {};
  for (const r of all) {
    for (const f of MASKABLE_SINGLE_FIELDS) {
      const v = String((r as Record<string, unknown>)[f]);
      (freq[f] ??= {})[v] = (freq[f]![v] ?? 0) + 1;
    }
  }
  const totalPages = Math.ceil(all.length / pageSizeClamped);
  const p = Math.min(Math.max(page, 1), Math.max(totalPages, 1));
  const items: PublicReviewDto[] = all.slice((p - 1) * pageSizeClamped, p * pageSizeClamped).map((r) => {
    const masked: string[] = [];
    const dto: PublicReviewDto = {
      id: r.id,
      academicYear: offering.academicYear,
      observedFormat: r.observedFormat,
      attendanceFrequency: r.attendanceFrequency,
      attendanceMethods: r.attendanceMethods,
      attendanceRequired: r.attendanceRequired,
      weeklyStudyTime: r.weeklyStudyTime,
      assignmentFrequency: r.assignmentFrequency,
      assignmentTime: r.assignmentTime,
      groupWorkFrequency: r.groupWorkFrequency,
      assessmentMethods: r.assessmentMethods,
      midtermExam: r.midtermExam,
      finalExam: r.finalExam,
      examFormats: r.examFormats,
      midtermMaterialPolicy: r.midtermMaterialPolicy,
      finalMaterialPolicy: r.finalMaterialPolicy,
      perceivedDifficulty: r.perceivedDifficulty,
      workloadRating: r.workloadRating,
      evaluationClarity: r.evaluationClarity,
      comment: r.commentStatus === "APPROVED" ? r.comment : null,
      maskedFields: masked,
    };
    for (const f of MASKABLE_SINGLE_FIELDS) {
      const v = String((r as Record<string, unknown>)[f]);
      if ((freq[f]![v] ?? 0) < 2) {
        (dto as unknown as Record<string, unknown>)[f] = "MASKED";
        masked.push(f);
      }
    }
    return dto;
  });
  return { available: true as const, items, page: p, totalPages };
}
