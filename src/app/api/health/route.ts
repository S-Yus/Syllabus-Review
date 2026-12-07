import { getDb } from "@/server/db/client";
import { jsonResponse } from "@/server/http/handler";
import { withRedis } from "@/server/redis/client";

export const dynamic = "force-dynamic";

/** ヘルスチェック（内部情報を返さない） */
export async function GET() {
  const checks = { database: false, redis: false };
  try {
    await getDb().$queryRaw`SELECT 1`;
    checks.database = true;
  } catch {
    /* noop */
  }
  try {
    checks.redis = (await withRedis((r) => r.ping())) === "PONG";
  } catch {
    /* noop */
  }
  const ok = checks.database && checks.redis;
  return jsonResponse({ status: ok ? "ok" : "degraded", checks }, ok ? 200 : 503);
}
