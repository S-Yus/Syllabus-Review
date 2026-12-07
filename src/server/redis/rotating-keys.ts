import { randomBytes } from "node:crypto";
import { hmacHex } from "@/lib/crypto";
import { withRedis } from "./client";
import { RedisKeys, TTL } from "./keys";

/**
 * 短期用途の識別子（メール・IP のレート制限キー）を作るための日替わり鍵。
 * - 日（UTC）ごとにランダムな 32byte 鍵を Redis 上に SET NX で生成し、48 時間で自動消去する。
 * - Redis は永続化しないため、期限後は鍵を再現できず、過去のレート制限キーを再計算できない（鍵の廃棄）。
 * - 実際の識別子は HMAC(環境変数の用途別秘密鍵, 日替わり鍵, 値) とし、Redis 単独の漏洩でも逆算できない。
 */
export const DAY_SECONDS = 86400;

export function currentEpochDay(nowMs: number = Date.now()): number {
  return Math.floor(nowMs / 1000 / DAY_SECONDS);
}

async function getOrCreateDailyKey(purpose: string, epoch: number): Promise<string> {
  return withRedis(async (redis) => {
    const key = RedisKeys.rotatingKey(purpose, epoch);
    const candidate = randomBytes(32).toString("hex");
    await redis.set(key, candidate, "EX", TTL.rotatingKeySeconds, "NX");
    const value = await redis.get(key);
    if (!value) throw new Error("rotating key missing");
    return value;
  });
}

/** 短期識別子を生成する（値は同日内のみ一致し、日を跨ぐと別値になる） */
export async function shortTermIdentifier(
  purpose: "email" | "ip",
  envSecret: string,
  value: string,
  nowMs: number = Date.now(),
): Promise<string> {
  const epoch = currentEpochDay(nowMs);
  const dailyKey = await getOrCreateDailyKey(purpose, epoch);
  return hmacHex(envSecret, `short-term-${purpose}-v1`, [dailyKey, value]).slice(0, 40);
}
