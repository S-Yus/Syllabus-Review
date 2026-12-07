import rateLimits from "@config/rate-limits.json";
import { z } from "zod";
import { getEnv } from "@/lib/config/env";
import { addDays, jstDate } from "@/lib/dates";
import { Errors } from "@/lib/errors";
import { getDb } from "@/server/db/client";
import { consumeRateLimits } from "@/server/redis/rate-limit";
import { shortTermIdentifier } from "@/server/redis/rotating-keys";

/**
 * 大学メールを持たない権利者向けの削除依頼窓口。
 * 連絡先は「依頼への返信」のみに利用し、レビュー DB とは結合しない。
 * 保存期間：受付から最大 180 日、対応完了後 90 日で自動削除（OPERATIONS.md 参照）。
 */
export const RIGHTS_RETENTION_DAYS = 180;
export const RIGHTS_RETENTION_AFTER_CLOSE_DAYS = 90;

export const rightsRequestSchema = z
  .object({
    contactName: z.string().trim().min(1).max(100),
    contactEmail: z.email().max(254),
    relationship: z.string().trim().min(1).max(100),
    targetUrl: z.string().trim().max(500).nullable().optional(),
    description: z.string().trim().min(10).max(2000),
    consent: z.literal(true),
  })
  .strict();

export async function submitRightsRequest(input: z.output<typeof rightsRequestSchema>, clientIp: string) {
  const ipId = await shortTermIdentifier("ip", getEnv().IP_RATE_LIMIT_SECRET, clientIp);
  const limit = await consumeRateLimits([{ scope: "rights", subject: ipId, rules: rateLimits.rightsRequest.perIp }]);
  if (!limit.allowed) throw Errors.rateLimited(limit.retryAfterSeconds);
  // targetUrl は自サイトの URL のみ受け付け、サーバーから取得はしない（SSRF 防止）
  let targetUrl: string | null = null;
  if (input.targetUrl) {
    try {
      const u = new URL(input.targetUrl);
      if (u.origin === new URL(getEnv().APP_ORIGIN).origin) targetUrl = u.pathname.slice(0, 300);
    } catch {
      targetUrl = null;
    }
  }
  const today = jstDate();
  await getDb().rightsRequest.create({
    data: {
      contactName: input.contactName,
      contactEmail: input.contactEmail,
      relationship: input.relationship,
      targetUrl,
      description: input.description,
      createdDate: today,
      purgeAfter: addDays(today, RIGHTS_RETENTION_DAYS),
    },
  });
  return { received: true };
}
