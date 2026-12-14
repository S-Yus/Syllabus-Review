import { z } from "zod";
import { MODERATION_CATEGORIES, MODERATION_DECISIONS } from "@/features/moderation/types";
import { AppError, Errors } from "@/lib/errors";
import { getDb } from "@/server/db/client";
import { recordModerationAction } from "@/server/services/admin-auth-service";
import { moderationDailyStats, moderationStatus, setLlmModerationEnabled } from "./service";

/**
 * 管理画面向けの LLM モデレーション情報。
 * - 返すのは件数・判定・カテゴリ・バージョンのみ。投稿者単位の集計・本文の追加保存・学習用の書き出しは行わない。
 * - 誤判定統計は「自動判定」と「管理者の最終判断（自由記述の承認・却下、明示的な訂正）」の突き合わせで作る。
 */

export const llmFeedbackSchema = z
  .object({
    verdict: z.enum(["CORRECT", "WRONG"]),
    /** WRONG のとき、管理者が正しいと考える判定とカテゴリ */
    decision: z.enum(MODERATION_DECISIONS).nullable().optional(),
    categories: z.array(z.enum(MODERATION_CATEGORIES)).max(6).optional(),
  })
  .strict();

export async function llmModerationOverview() {
  const db = getDb();
  type Row = { decision: string; comment_status: string | null; n: bigint };
  type VRow = { decision: string; admin_verdict: string | null; n: bigint };
  type SRow = { source: string; n: bigint };
  const [status, daily, byOutcome, byVerdict, unaudited, bySource, requested] = await Promise.all([
    moderationStatus(),
    moderationDailyStats(14),
    db.$queryRaw<Row[]>`
      SELECT cm.decision, r.comment_status, count(*)::bigint AS n
      FROM comment_moderations cm JOIN reviews r ON r.id = cm.review_id
      WHERE r.status <> 'DELETED' GROUP BY 1, 2`,
    db.$queryRaw<VRow[]>`SELECT decision, admin_verdict, count(*)::bigint AS n FROM comment_moderations GROUP BY 1, 2`,
    // 自動確認できなかった（LLM 停止・無効）まま保留中の自由記述
    db.$queryRaw<{ n: bigint }[]>`
      SELECT count(*)::bigint AS n FROM comment_moderations cm JOIN reviews r ON r.id = cm.review_id
      WHERE cm.source IN ('UNAVAILABLE', 'DISABLED') AND r.comment_status = 'PENDING' AND r.status <> 'DELETED'`,
    db.$queryRaw<SRow[]>`SELECT source, count(*)::bigint AS n FROM comment_moderations GROUP BY 1`,
    db.commentModeration.count({ where: { humanReviewRequested: true } }),
  ]);
  const num = (n: bigint) => Number(n);
  // 管理者の最終判断との突き合わせ（PENDING は未確定なので除外）
  const confusion = byOutcome
    .filter((r) => r.comment_status === "APPROVED" || r.comment_status === "REJECTED")
    .map((r) => ({ autoDecision: r.decision, adminOutcome: r.comment_status, count: num(r.n) }));
  const approved = (d: string) => confusion.filter((c) => c.autoDecision === d && c.adminOutcome === "APPROVED").reduce((s, c) => s + c.count, 0);
  const rejected = (d: string) => confusion.filter((c) => c.autoDecision === d && c.adminOutcome === "REJECTED").reduce((s, c) => s + c.count, 0);
  const flaggedDecisions = ["REQUEST_REVISION", "BLOCK", "HUMAN_REVIEW"];
  const flaggedApproved = flaggedDecisions.reduce((s, d) => s + approved(d), 0);
  const flaggedTotal = flaggedDecisions.reduce((s, d) => s + approved(d) + rejected(d), 0);
  const allowRejected = rejected("ALLOW");
  const allowTotal = approved("ALLOW") + rejected("ALLOW");
  return {
    status,
    daily,
    counts: {
      bySource: Object.fromEntries(bySource.map((r) => [r.source, num(r.n)])),
      pendingByDecision: Object.fromEntries(byOutcome.filter((r) => r.comment_status === "PENDING").map((r) => [r.decision, num(r.n)])),
      unauditedPending: num(unaudited[0]?.n ?? 0n),
      humanReviewRequested: requested,
    },
    misjudgment: {
      confusion,
      /** 自動で問題ありとされたが管理者が承認した割合（過検出の目安） */
      flaggedButApprovedRate: flaggedTotal ? flaggedApproved / flaggedTotal : null,
      /** 自動で ALLOW だったが管理者が却下した割合（見逃しの目安） */
      allowedButRejectedRate: allowTotal ? allowRejected / allowTotal : null,
      explicitFeedback: byVerdict.filter((r) => r.admin_verdict).map((r) => ({ decision: r.decision, verdict: r.admin_verdict, count: num(r.n) })),
      note: "管理者が確認した件数のみに基づく。確認されない投稿の誤判定は含まれない（選択バイアスあり）。",
    },
  };
}

export async function setLlmKillSwitch(adminId: string, enabled: boolean, reasonCode: string) {
  await setLlmModerationEnabled(enabled);
  await recordModerationAction({ adminId, targetType: "system", targetId: "llm_moderation", action: enabled ? "ENABLE_LLM_MODERATION" : "DISABLE_LLM_MODERATION", reasonCode });
  return { enabled };
}

export async function recordLlmFeedback(adminId: string, reviewId: string, input: z.output<typeof llmFeedbackSchema>) {
  const db = getDb();
  const rec = await db.commentModeration.findUnique({ where: { reviewId } });
  if (!rec) throw Errors.notFound("自動確認の記録");
  if (input.verdict === "WRONG" && !input.decision) {
    throw new AppError("VALIDATION_FAILED", 400, "誤判定とする場合は正しい判定を選択してください。");
  }
  await db.commentModeration.update({
    where: { reviewId },
    data: {
      adminVerdict: input.verdict,
      adminDecision: input.verdict === "WRONG" ? (input.decision ?? null) : rec.decision,
      adminCategories: input.verdict === "WRONG" ? (input.categories ?? []) : rec.categories,
    },
  });
  await recordModerationAction({ adminId, targetType: "review", targetId: reviewId, action: `LLM_FEEDBACK_${input.verdict}`, reasonCode: "OTHER" });
  return { ok: true };
}
