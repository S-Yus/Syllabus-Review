import { z } from "zod";
import { GpaBand } from "@/generated/prisma/enums";
import { getEnv } from "@/lib/config/env";
import { hmacHex, randomToken, isWellFormedToken } from "@/lib/crypto";
import { withRedis } from "@/server/redis/client";
import { RedisKeys, TTL } from "@/server/redis/keys";

/**
 * 匿名セッション（Opaque Token 方式）。
 * - Cookie には 256bit のランダムトークンのみ。Redis のキーはトークンの HMAC。
 * - セッションにはメールアドレス・学籍番号・メールの HMAC を保存しない。
 * - anonSecret はセッション内でのみ有効な匿名シークレット。科目別 nullifier の導出に使う。
 * - sid は Redis 上のレート制限・フォーム所有確認のための揮発的 ID（永続 DB には保存しない）。
 */

export const SESSION_COOKIE = "__Host-sit_session";
const ROTATE_AFTER_MS = 24 * 60 * 60 * 1000;
const ROTATION_GRACE_SECONDS = 60;

const sessionSchema = z.object({
  v: z.literal(1),
  verified: z.boolean(),
  studentVerified: z.boolean(),
  anonSecret: z.string(),
  sid: z.string(),
  csrf: z.string(),
  gpaBand: z.enum(GpaBand).nullable(),
  createdAt: z.number(),
  expiresAt: z.number(),
  lastActiveAt: z.number(),
  rotatedAt: z.number(),
});
export type SessionData = z.infer<typeof sessionSchema>;

export interface LoadedSession {
  data: SessionData;
  /** トークンがローテーションされた場合の新トークン（Cookie を更新すること） */
  rotatedToken?: string;
}

function tokenKey(token: string): string {
  return RedisKeys.session(hmacHex(getEnv().SESSION_HMAC_SECRET, "session-token-v1", [token]));
}

function ttlFor(data: SessionData, now: number): number {
  const remainingAbsolute = Math.floor((data.expiresAt - now) / 1000);
  return Math.max(1, Math.min(TTL.sessionIdleSeconds, remainingAbsolute));
}

export async function createSession(opts: { studentVerified: boolean; now?: number }): Promise<{
  token: string;
  data: SessionData;
}> {
  const now = opts.now ?? Date.now();
  const token = randomToken(32);
  const data: SessionData = {
    v: 1,
    verified: true,
    studentVerified: opts.studentVerified,
    anonSecret: randomToken(32),
    sid: randomToken(16),
    csrf: randomToken(32),
    gpaBand: null,
    createdAt: now,
    expiresAt: now + TTL.sessionMaxSeconds * 1000,
    lastActiveAt: now,
    rotatedAt: now,
  };
  await withRedis((r) => r.set(tokenKey(token), JSON.stringify(data), "EX", ttlFor(data, now)));
  return { token, data };
}

export async function loadSession(token: string | undefined | null, now = Date.now()): Promise<LoadedSession | null> {
  if (!token || !isWellFormedToken(token, 32, 32)) return null;
  const key = tokenKey(token);
  const raw = await withRedis((r) => r.get(key));
  if (!raw) return null;
  let data: SessionData;
  try {
    data = sessionSchema.parse(JSON.parse(raw));
  } catch {
    await withRedis((r) => r.del(key));
    return null;
  }
  if (now >= data.expiresAt) {
    await withRedis((r) => r.del(key));
    return null;
  }
  data.lastActiveAt = now;

  if (now - data.rotatedAt > ROTATE_AFTER_MS) {
    // トークン更新（匿名シークレットは維持）。旧トークンは並列リクエストのため短時間のみ有効
    const newToken = randomToken(32);
    data.rotatedAt = now;
    data.csrf = randomToken(32);
    await withRedis((r) =>
      r
        .multi()
        .set(tokenKey(newToken), JSON.stringify(data), "EX", ttlFor(data, now))
        .expire(key, ROTATION_GRACE_SECONDS)
        .exec(),
    );
    return { data, rotatedToken: newToken };
  }
  await withRedis((r) => r.set(key, JSON.stringify(data), "EX", ttlFor(data, now)));
  return { data };
}

export async function updateSessionData(
  token: string,
  mutate: (d: SessionData) => void,
  now = Date.now(),
): Promise<SessionData | null> {
  const loaded = await loadSession(token, now);
  if (!loaded) return null;
  const effectiveToken = loaded.rotatedToken ?? token;
  mutate(loaded.data);
  await withRedis((r) => r.set(tokenKey(effectiveToken), JSON.stringify(loaded.data), "EX", ttlFor(loaded.data, now)));
  return loaded.data;
}

export async function destroySession(token: string | undefined | null): Promise<void> {
  if (!token || !isWellFormedToken(token, 32, 32)) return;
  await withRedis((r) => r.del(tokenKey(token)));
}

export function sessionCookieHeader(token: string, production: boolean): string {
  void production; // __Host- プレフィックスは常に Secure を要求する（localhost は安全なコンテキストとして扱われる）
  return `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${TTL.sessionMaxSeconds}`;
}

export function clearSessionCookieHeader(): string {
  return `${SESSION_COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`;
}

/** 学生向け機能（閲覧・投稿）を利用できるか */
export function canUseStudentFeatures(data: SessionData): boolean {
  const env = getEnv();
  if (!data.verified) return false;
  if (!env.studentFeaturesEnabled) return false;
  if (env.studentVerificationMode === "pattern") return data.studentVerified;
  return true;
}
