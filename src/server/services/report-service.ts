import rateLimits from "@config/rate-limits.json";
import { z } from "zod";
import { Prisma } from "@/generated/prisma/client";
import { ReportReason } from "@/generated/prisma/enums";
import { normalizeComment } from "@/features/reviews/text";
import { getEnv } from "@/lib/config/env";
import { hmacHex } from "@/lib/crypto";
import { addDays, jstDate } from "@/lib/dates";
import { AppError, Errors } from "@/lib/errors";
import { getDb } from "@/server/db/client";
import { consumeRateLimits } from "@/server/redis/rate-limit";
import type { SessionData } from "./session-service";

/**
 * 通報。通報者のメール・セッション ID を保存しない。
 * 同一セッションから同一対象への重複通報は、レビュー用とは別の秘密鍵・用途ラベルの nullifier で 1 件までに制限する。
 * 通報件数だけで自動削除はしない。個人情報の通報のみ、管理者確認まで自由記述を一時的に非表示にする（プライバシー優先）。
 */

export const reportSchema = z
  .object({
    reason: z.enum(ReportReason),
    description: z.string().max(2000).nullable().optional(),
  })
  .strict()
  .transform((v, ctx) => {
    if (!v.description) return { reason: v.reason, description: null };
    const n = normalizeComment(v.description);
    if (n.hasControlChars || n.length > 500) {
      ctx.addIssue({ code: "custom", path: ["description"], message: "500文字以内で入力してください" });
      return z.NEVER;
    }
    return { reason: v.reason, description: n.text || null };
  });
export type ReportInput = z.output<typeof reportSchema>;

const REPORT_KEY_TTL_DAYS = 35;

function reportNullifier(anonSecret: string, targetKey: string) {
  return hmacHex(getEnv().REPORT_NULLIFIER_SECRET, "report-nullifier-v1", [anonSecret, targetKey]);
}

const SEVERITY_BY_REASON: Record<string, "LOW" | "MEDIUM" | "HIGH"> = {
  PERSONAL_INFORMATION: "HIGH",
  DEFAMATION: "HIGH",
  RIGHTS_INFRINGEMENT: "HIGH",
  COPYRIGHT: "MEDIUM",
  EXAM_MISCONDUCT: "MEDIUM",
  INACCURATE: "LOW",
  OUTDATED: "LOW",
  WRONG_COURSE: "LOW",
  OTHER: "LOW",
};

async function submit(session: SessionData, targetKey: string, offeringId: string, reviewId: string | null, input: ReportInput) {
  const limit = await consumeRateLimits([{ scope: "report", subject: session.sid, rules: rateLimits.report.perSession }]);
  if (!limit.allowed) throw Errors.rateLimited(limit.retryAfterSeconds);
  const today = jstDate();
  const db = getDb();
  try {
    await db.$transaction(async (tx) => {
      await tx.reportSubmissionKey.create({
        data: { targetKey, nullifierHash: reportNullifier(session.anonSecret, targetKey), expiresDate: addDays(today, REPORT_KEY_TTL_DAYS) },
      });
      await tx.report.create({
        data: { reviewId, offeringId, reason: input.reason, description: input.description, createdDate: today },
      });
      if (reviewId) {
        await tx.reviewFlag.create({
          data: {
            reviewId,
            flagType: "USER_REPORT",
            severity: SEVERITY_BY_REASON[input.reason] ?? "LOW",
            reasonCode: `REPORT_${input.reason}`,
            penalty: 0,
            detectorVersion: "report-1.0.0",
          },
        });
        if (input.reason === "PERSONAL_INFORMATION") {
          await tx.review.updateMany({ where: { id: reviewId, commentStatus: "APPROVED" }, data: { commentStatus: "PENDING" } });
        }
      }
    });
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") {
      throw new AppError("CONFLICT", 409, "この対象は既に通報済みです。");
    }
    throw e;
  }
  return { reported: true };
}

export async function reportReview(session: SessionData, reviewId: string, input: ReportInput) {
  const review = await getDb().review.findUnique({ where: { id: reviewId }, select: { id: true, offeringId: true, status: true } });
  if (!review || review.status !== "PUBLISHED") throw Errors.notFound("レビュー");
  return submit(session, `review:${review.id}`, review.offeringId, review.id, input);
}

export async function reportOffering(session: SessionData, offeringId: string, input: ReportInput) {
  const offering = await getDb().courseOffering.findUnique({ where: { id: offeringId }, select: { id: true } });
  if (!offering) throw Errors.notFound("開講クラス");
  return submit(session, `offering:${offering.id}`, offering.id, null, input);
}
