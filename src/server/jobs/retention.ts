import { addDays, jstDate, jstDateString } from "@/lib/dates";
import { getDb } from "@/server/db/client";
import { logger } from "@/server/logger";
import { SETTING_KEYS, setSetting } from "@/server/repositories/settings-repository";

/**
 * データ保持期限処理（日次）。保持期間は docs/PRIVACY.md と一致させること。
 * - 重複投稿防止キー・通報防止キー：35 日（expires_date 経過で削除）
 * - 解決済み通報：解決から 90 日
 * - モデレーション履歴：180 日
 * - 権利者削除依頼：purge_after 経過で削除（受付から最大 180 日、完了後 90 日）
 * - 使用済み・期限切れの管理者登録トークン：即時削除
 * - 削除状態のレビュー行（通常は物理削除済み）：念のため削除
 * Redis 上の OTP・セッション・レート制限等は TTL で自動失効する。
 */
export async function runRetention(now = new Date()) {
  const db = getDb();
  const today = jstDate(now);
  const [submissionKeys, reportKeys, reports, actions, rights, tokens, deletedReviews] = await db.$transaction([
    db.reviewSubmissionKey.deleteMany({ where: { expiresDate: { lt: today } } }),
    db.reportSubmissionKey.deleteMany({ where: { expiresDate: { lt: today } } }),
    db.report.deleteMany({ where: { status: { not: "OPEN" }, resolvedDate: { lt: addDays(today, -90) } } }),
    db.moderationAction.deleteMany({ where: { createdAt: { lt: addDays(now, -180) } } }),
    db.rightsRequest.deleteMany({ where: { purgeAfter: { lt: today } } }),
    db.adminEnrollmentToken.deleteMany({ where: { OR: [{ usedAt: { not: null } }, { expiresAt: { lt: now } }] } }),
    db.review.deleteMany({ where: { status: "DELETED" } }),
  ]);
  const summary = {
    date: jstDateString(now),
    submissionKeys: submissionKeys.count,
    reportKeys: reportKeys.count,
    reports: reports.count,
    moderationActions: actions.count,
    rightsRequests: rights.count,
    enrollmentTokens: tokens.count,
    deletedReviews: deletedReviews.count,
  };
  await setSetting(SETTING_KEYS.lastRetentionRun, summary);
  logger.info("job.retention", {
    job: "retention",
    deleted: submissionKeys.count + reportKeys.count + reports.count + actions.count + rights.count + tokens.count + deletedReviews.count,
  });
  return summary;
}
