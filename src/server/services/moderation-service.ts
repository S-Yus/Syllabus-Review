import { z } from "zod";
import { ChangeFlag, ClassFormat, MetadataStatus } from "@/generated/prisma/enums";
import { addDays, dateOnly, jstDate } from "@/lib/dates";
import { AppError, Errors } from "@/lib/errors";
import { getDb } from "@/server/db/client";
import { getSetting, setSetting, SETTING_KEYS } from "@/server/repositories/settings-repository";
import { recordModerationAction } from "./admin-auth-service";
import { hardDeleteReview } from "./review-service";
import { AUTOHIDE_CAP_REASON } from "./report-service";
import {
  recomputeCourseCrossYearScheduled,
  recomputeOfferingScheduled,
  removeReviewFromSnapshots,
  runStatisticsSnapshot,
} from "./statistics-service";

/**
 * モデレーション。
 * 管理者が学生のメールアドレス・学籍番号・IP・セッショントークン、
 * 複数講義への投稿を関連付けた一覧を取得できる API は存在しない（そもそも保存していない）。
 * 全操作は理由コード付きで moderation_actions に記録する。
 */

export const REASON_CODES = [
  "POLICY_COMPLIANT",
  "PERSONAL_INFORMATION",
  "DEFAMATION",
  "HARASSMENT",
  "EXAM_CONTENT",
  "COPYRIGHT",
  "RIGHTS_REQUEST",
  "SPAM_OR_MANIPULATION",
  "INACCURATE",
  "WRONG_COURSE",
  "OTHER",
] as const;

export const reviewActionSchema = z
  .object({
    action: z.enum(["APPROVE_REVIEW", "HIDE_REVIEW", "REJECT_REVIEW", "DELETE_REVIEW", "APPROVE_COMMENT", "REJECT_COMMENT", "DISMISS_FLAGS"]),
    reasonCode: z.enum(REASON_CODES),
    note: z.string().max(500).nullable().optional(),
  })
  .strict();

export async function dashboard() {
  const db = getDb();
  const since = addDays(jstDate(), -7);
  const [pendingReviews, pendingComments, openReports, flagGroups, burst, lastStats, lastRetention, paused, openRights, piToday, overCap] =
    await Promise.all([
      db.review.count({ where: { status: "PENDING" } }),
      db.review.count({ where: { commentStatus: "PENDING", status: { not: "DELETED" } } }),
      db.report.count({ where: { status: "OPEN" } }),
      db.reviewFlag.groupBy({ by: ["flagType"], where: { resolutionStatus: "OPEN", severity: { not: "INFO" } }, _count: { _all: true } }),
      db.review.groupBy({
        by: ["offeringId"],
        where: { createdDate: { gte: since } },
        _count: { _all: true },
        orderBy: { _count: { offeringId: "desc" } },
        take: 10,
      }),
      getSetting<unknown>(SETTING_KEYS.lastStatisticsRun, null),
      getSetting<unknown>(SETTING_KEYS.lastRetentionRun, null),
      getSetting<boolean>(SETTING_KEYS.submissionsPaused, false),
      db.rightsRequest.count({ where: { status: { not: "CLOSED" } } }),
      // 通報の急増の警告用（件数のみ。監査 ABUSE-04）
      db.report.count({ where: { reason: "PERSONAL_INFORMATION", createdDate: { gte: jstDate() } } }),
      db.reviewFlag.count({ where: { reasonCode: AUTOHIDE_CAP_REASON, resolutionStatus: "OPEN" } }),
    ]);
  const offerings = await db.courseOffering.findMany({
    where: { id: { in: burst.map((b) => b.offeringId) } },
    include: { course: { select: { nameJa: true, courseCode: true } } },
  });
  return {
    pendingReviews,
    pendingComments,
    openReports,
    openRightsRequests: openRights,
    personalInfoReportsToday: piToday,
    autoHideCapExceeded: overCap,
    flagCounts: flagGroups.map((g) => ({ flagType: g.flagType, count: g._count._all })),
    // 科目別の投稿集中状況（直近 7 日、開講クラス単位の集約件数のみ）
    submissionConcentration: burst.map((b) => {
      const o = offerings.find((x) => x.id === b.offeringId);
      return {
        offeringId: b.offeringId,
        label: o ? `${o.course.courseCode} ${o.course.nameJa} (${o.academicYear})` : b.offeringId,
        count: b._count._all,
      };
    }),
    lastStatisticsRun: lastStats,
    lastRetentionRun: lastRetention,
    submissionsPaused: paused,
  };
}

export async function listQueue(kind: "reviews" | "comments", page: number) {
  const db = getDb();
  const where = kind === "reviews" ? { status: "PENDING" as const } : { commentStatus: "PENDING" as const, status: { not: "DELETED" as const } };
  const take = 20;
  const [total, items] = await Promise.all([
    db.review.count({ where }),
    db.review.findMany({
      where,
      orderBy: { createdDate: "asc" },
      skip: (page - 1) * take,
      take,
      include: {
        flags: { where: { resolutionStatus: "OPEN" } },
        offering: { include: { course: { select: { nameJa: true, courseCode: true } } } },
        reports: { where: { status: "OPEN" }, select: { id: true, reason: true, description: true } },
        commentModeration: true,
      },
    }),
  ]);
  return {
    total,
    page,
    items: items.map((r) => ({
      id: r.id,
      course: `${r.offering.course.courseCode} ${r.offering.course.nameJa}`,
      offering: { id: r.offeringId, academicYear: r.offering.academicYear, semester: r.offering.semester, sectionCode: r.offering.sectionCode },
      status: r.status,
      commentStatus: r.commentStatus,
      comment: r.comment,
      qualityScore: r.qualityScore,
      scoringVersion: r.scoringVersion,
      createdDate: dateOnly(r.createdDate),
      perceivedDifficulty: r.perceivedDifficulty,
      workloadRating: r.workloadRating,
      observedFormat: r.observedFormat,
      flags: r.flags.map((f) => ({ id: f.id, flagType: f.flagType, severity: f.severity, reasonCode: f.reasonCode, penalty: f.penalty, detectorVersion: f.detectorVersion })),
      reports: r.reports,
      // 自由記述の自動確認結果（本文の引用・修正案は保存していない）
      commentModeration: r.commentModeration
        ? {
            decision: r.commentModeration.decision,
            source: r.commentModeration.source,
            categories: r.commentModeration.categories,
            severity: r.commentModeration.severity,
            model: r.commentModeration.modelName,
            promptVersion: r.commentModeration.promptVersion,
            policyVersion: r.commentModeration.policyVersion,
            humanReviewRequested: r.commentModeration.humanReviewRequested,
            adminVerdict: r.commentModeration.adminVerdict,
          }
        : null,
    })),
  };
}

export async function actOnReview(adminId: string, reviewId: string, input: z.output<typeof reviewActionSchema>) {
  const db = getDb();
  const review = await db.review.findUnique({ where: { id: reviewId }, include: { offering: { select: { courseId: true } } } });
  if (!review) throw Errors.notFound("レビュー");
  const today = jstDate();
  const wasPublished = review.status === "PUBLISHED";

  switch (input.action) {
    case "APPROVE_REVIEW":
      await db.review.update({ where: { id: reviewId }, data: { status: "PUBLISHED" } });
      break;
    case "HIDE_REVIEW":
      await db.review.update({ where: { id: reviewId }, data: { status: "HIDDEN" } });
      break;
    case "REJECT_REVIEW":
      await db.review.update({ where: { id: reviewId }, data: { status: "REJECTED" } });
      break;
    case "APPROVE_COMMENT":
      if (!review.comment) throw new AppError("BAD_REQUEST", 400, "自由記述がありません。");
      await db.review.update({ where: { id: reviewId }, data: { commentStatus: "APPROVED" } });
      break;
    case "REJECT_COMMENT":
      if (!review.comment) throw new AppError("BAD_REQUEST", 400, "自由記述がありません。");
      await db.review.update({ where: { id: reviewId }, data: { commentStatus: "REJECTED" } });
      break;
    case "DISMISS_FLAGS":
      break;
    case "DELETE_REVIEW":
      await recordModerationAction({ adminId, targetType: "review", targetId: reviewId, action: input.action, reasonCode: input.reasonCode, note: input.note });
      await hardDeleteReview(reviewId, review.offeringId, review.offering.courseId);
      return { ok: true };
  }
  const resolution = input.action === "APPROVE_REVIEW" || input.action === "APPROVE_COMMENT" || input.action === "DISMISS_FLAGS" ? "DISMISSED" : "CONFIRMED";
  await db.reviewFlag.updateMany({ where: { reviewId, resolutionStatus: "OPEN" }, data: { resolutionStatus: resolution, resolvedDate: today } });
  await recordModerationAction({ adminId, targetType: "review", targetId: reviewId, action: input.action, reasonCode: input.reasonCode, note: input.note });
  if (wasPublished && (input.action === "HIDE_REVIEW" || input.action === "REJECT_REVIEW")) {
    // 緊急非公開時は関連スナップショットも即時更新
    await removeReviewFromSnapshots(review.offeringId, review.offering.courseId, reviewId);
  }
  return { ok: true };
}

export const reportActionSchema = z
  .object({ action: z.enum(["DISMISS", "ACTION_TAKEN"]), reasonCode: z.enum(REASON_CODES), note: z.string().max(500).nullable().optional() })
  .strict();

export async function listReports(page: number) {
  const db = getDb();
  const take = 20;
  const [total, items] = await Promise.all([
    db.report.count({ where: { status: "OPEN" } }),
    db.report.findMany({
      where: { status: "OPEN" },
      orderBy: { createdDate: "asc" },
      skip: (page - 1) * take,
      take,
      include: { offering: { include: { course: { select: { nameJa: true, courseCode: true } } } }, review: { select: { id: true, status: true, comment: true, commentStatus: true } } },
    }),
  ]);
  return {
    total,
    page,
    items: items.map((r) => ({
      id: r.id,
      reason: r.reason,
      description: r.description,
      createdDate: dateOnly(r.createdDate),
      course: `${r.offering.course.courseCode} ${r.offering.course.nameJa} (${r.offering.academicYear})`,
      offeringId: r.offeringId,
      review: r.review,
    })),
  };
}

export async function resolveReport(adminId: string, reportId: string, input: z.output<typeof reportActionSchema>) {
  const db = getDb();
  const report = await db.report.findUnique({ where: { id: reportId } });
  if (!report) throw Errors.notFound("通報");
  await db.report.update({ where: { id: reportId }, data: { status: input.action === "DISMISS" ? "DISMISSED" : "ACTION_TAKEN", resolvedDate: jstDate() } });
  await recordModerationAction({ adminId, targetType: "report", targetId: reportId, action: input.action, reasonCode: input.reasonCode, note: input.note });
  return { ok: true };
}

export const offeringUpdateSchema = z
  .object({
    metadataStatus: z.enum(MetadataStatus).optional(),
    officialFormat: z.enum(ClassFormat).nullable().optional(),
    gradeReleaseDate: z.iso.date().nullable().optional(),
    syllabusUrl: z.url().nullable().optional(),
    changeFlags: z.array(z.enum(ChangeFlag)).max(3).optional(),
    excludeFromCrossYear: z.boolean().optional(),
    reasonCode: z.enum(REASON_CODES),
  })
  .strict();

export async function updateOfferingMetadata(adminId: string, offeringId: string, input: z.output<typeof offeringUpdateSchema>) {
  const db = getDb();
  const offering = await db.courseOffering.findUnique({ where: { id: offeringId }, select: { id: true, courseId: true } });
  if (!offering) throw Errors.notFound("開講クラス");
  if (input.syllabusUrl) {
    const u = new URL(input.syllabusUrl);
    if (u.protocol !== "https:" || u.hostname !== "syllabus.sic.shibaura-it.ac.jp") {
      throw Errors.validation([{ path: "syllabusUrl", message: "公式シラバスの https URL のみ登録できます" }]);
    }
  }
  await db.$transaction(async (tx) => {
    await tx.courseOffering.update({
      where: { id: offeringId },
      data: {
        ...(input.metadataStatus ? { metadataStatus: input.metadataStatus, verifiedAt: input.metadataStatus === "VERIFIED" ? new Date() : undefined } : {}),
        ...(input.officialFormat !== undefined ? { officialFormat: input.officialFormat } : {}),
        ...(input.gradeReleaseDate !== undefined ? { gradeReleaseDate: input.gradeReleaseDate ? new Date(`${input.gradeReleaseDate}T00:00:00Z`) : null } : {}),
        ...(input.syllabusUrl !== undefined ? { syllabusUrl: input.syllabusUrl } : {}),
        metadataVersion: { increment: 1 },
      },
    });
    if (input.changeFlags !== undefined || input.excludeFromCrossYear !== undefined) {
      await tx.offeringMetadata.upsert({
        where: { offeringId },
        update: {
          ...(input.changeFlags !== undefined ? { changeFlags: input.changeFlags } : {}),
          ...(input.excludeFromCrossYear !== undefined ? { excludeFromCrossYear: input.excludeFromCrossYear } : {}),
        },
        create: { offeringId, changeFlags: input.changeFlags ?? [], excludeFromCrossYear: input.excludeFromCrossYear ?? false },
      });
    }
  });
  await recordModerationAction({ adminId, targetType: "offering", targetId: offeringId, action: "UPDATE_METADATA", reasonCode: input.reasonCode });
  return { ok: true };
}

export async function setSubmissionsPaused(adminId: string, paused: boolean, reasonCode: string) {
  await setSetting(SETTING_KEYS.submissionsPaused, paused);
  await recordModerationAction({ adminId, targetType: "system", targetId: "submissions", action: paused ? "PAUSE_SUBMISSIONS" : "RESUME_SUBMISSIONS", reasonCode });
  return { paused };
}

export async function triggerRecompute(adminId: string, target: { offeringId?: string; all?: boolean }) {
  if (target.all) {
    const r = await runStatisticsSnapshot();
    await recordModerationAction({ adminId, targetType: "system", targetId: "statistics", action: "RECOMPUTE_ALL", reasonCode: "OTHER" });
    return r;
  }
  if (target.offeringId) {
    const o = await getDb().courseOffering.findUnique({ where: { id: target.offeringId }, select: { courseId: true } });
    if (!o) throw Errors.notFound("開講クラス");
    // 定期更新と同じ規則で再計算する（手動の再計算で少数の変更の前後差が公開されないように。監査 STAT-02・STAT-04）
    await recomputeOfferingScheduled(target.offeringId);
    await recomputeCourseCrossYearScheduled(o.courseId);
    await recordModerationAction({ adminId, targetType: "offering", targetId: target.offeringId, action: "RECOMPUTE", reasonCode: "OTHER" });
    return { offerings: 1, courses: 1 };
  }
  throw new AppError("BAD_REQUEST", 400, "対象を指定してください。");
}

export async function listModerationActions(page: number) {
  const db = getDb();
  const take = 50;
  const items = await db.moderationAction.findMany({
    orderBy: { createdAt: "desc" },
    skip: (page - 1) * take,
    take,
    include: { admin: { select: { username: true } } },
  });
  return items.map((a) => ({
    id: a.id,
    admin: a.admin.username,
    targetType: a.targetType,
    targetId: a.targetId,
    action: a.action,
    reasonCode: a.reasonCode,
    note: a.note,
    createdAt: a.createdAt.toISOString(),
  }));
}

export async function listRightsRequests() {
  const rows = await getDb().rightsRequest.findMany({ where: { status: { not: "CLOSED" } }, orderBy: { createdDate: "asc" }, take: 100 });
  return rows.map((r) => ({ ...r, createdDate: dateOnly(r.createdDate), closedDate: dateOnly(r.closedDate), purgeAfter: dateOnly(r.purgeAfter) }));
}

export async function closeRightsRequest(adminId: string, id: string, reasonCode: string) {
  const today = jstDate();
  await getDb().rightsRequest.update({ where: { id }, data: { status: "CLOSED", closedDate: today, purgeAfter: addDays(today, 90) } });
  await recordModerationAction({ adminId, targetType: "rights_request", targetId: id, action: "CLOSE", reasonCode });
  return { ok: true };
}

/** 管理者用：開講クラスのメタデータ一覧（科目コード・科目名で検索） */
export async function listOfferingsForAdmin(q: string, page: number) {
  const db = getDb();
  const take = 30;
  const term = q.trim().slice(0, 100);
  const where = term
    ? { course: { OR: [{ courseCode: { contains: term, mode: "insensitive" as const } }, { nameJa: { contains: term, mode: "insensitive" as const } }] } }
    : {};
  const [total, rows] = await Promise.all([
    db.courseOffering.count({ where }),
    db.courseOffering.findMany({
      where,
      orderBy: [{ academicYear: "desc" }, { course: { courseCode: "asc" } }],
      skip: (page - 1) * take,
      take,
      include: { course: { select: { courseCode: true, nameJa: true } }, metadata: true, _count: { select: { reviews: true } } },
    }),
  ]);
  return {
    total,
    page,
    items: rows.map((o) => ({
      id: o.id,
      course: `${o.course.courseCode} ${o.course.nameJa}`,
      academicYear: o.academicYear,
      semester: o.semester,
      sectionCode: o.sectionCode,
      metadataStatus: o.metadataStatus,
      metadataVersion: o.metadataVersion,
      officialFormat: o.officialFormat,
      gradeReleaseDate: dateOnly(o.gradeReleaseDate),
      syllabusUrl: o.syllabusUrl,
      changeFlags: o.metadata?.changeFlags ?? [],
      excludeFromCrossYear: o.metadata?.excludeFromCrossYear ?? false,
      reviewCount: o._count.reviews,
    })),
  };
}
