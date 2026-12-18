import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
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
 * - anonSecret は Redis に平文で置かない。Cookie のトークン（サーバーはその HMAC しか持たない）から導出した鍵で
 *   AES-256-GCM 暗号化して保存する。Redis・DB・環境変数の秘密鍵をすべて持つ運営者でも、利用者のトークンなしには
 *   anonSecret を復元できず、nullifier を再計算して講義横断の投稿を結び付けられない（監査 ANON-01）。
 * - issuance は学期ごとの発行記録の照合値（HMAC(ISSUANCE_TAG_SECRET, 学期 ‖ 正規化メール)。D-19・D-26）。
 *   匿名の投稿権を受け取るときだけ使う。anonSecret と同じくトークン由来の鍵で暗号化して保存する。
 */

export const SESSION_COOKIE = "__Host-sit_session";
const ROTATE_AFTER_MS = 24 * 60 * 60 * 1000;
const ROTATION_GRACE_SECONDS = 60;

const sessionFields = {
  verified: z.boolean(),
  studentVerified: z.boolean(),
  sid: z.string(),
  csrf: z.string(),
  gpaBand: z.enum(GpaBand).nullable(),
  createdAt: z.number(),
  expiresAt: z.number(),
  lastActiveAt: z.number(),
  rotatedAt: z.number(),
};
const issuanceSchema = z.record(z.string().regex(/^20\d{2}[SA]$/), z.string().regex(/^[0-9a-f]{64}$/));
const sessionSchema = z.object({ v: z.literal(2), anonSecret: z.string(), issuance: issuanceSchema.default({}), ...sessionFields });
/** Redis に保存する形（anonSecret・issuance はトークン由来の鍵で暗号化） */
const storedSessionSchema = z.object({ v: z.literal(2), anonSecretEnc: z.string(), issuanceEnc: z.string().optional(), ...sessionFields });
export type SessionData = z.infer<typeof sessionSchema>;
type StoredSession = z.infer<typeof storedSessionSchema>;

const WRAP_LABEL = "sit-session-anon-secret-wrap-v2";
const ISSUANCE_WRAP_LABEL = "sit-session-issuance-wrap-v1";

function wrapKey(label: string, token: string): Buffer {
  // トークンは 256bit の一様乱数なので、ラベル付き SHA-256 で十分な鍵導出になる。サーバー側の秘密鍵は混ぜない
  //（混ぜても運営者は持っているため意味がない）。用途ごとにラベルを分ける。
  return createHash("sha256").update(label).update("\0").update(token).digest();
}

function seal(label: string, plaintext: string, token: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", wrapKey(label, token), iv);
  cipher.setAAD(Buffer.from(label));
  const ct = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), ct]).toString("base64url");
}

function open(label: string, sealed: string, token: string): string {
  const buf = Buffer.from(sealed, "base64url");
  if (buf.length < 29) throw new Error("sealed value too short");
  const decipher = createDecipheriv("aes-256-gcm", wrapKey(label, token), buf.subarray(0, 12));
  decipher.setAAD(Buffer.from(label));
  decipher.setAuthTag(buf.subarray(12, 28));
  return Buffer.concat([decipher.update(buf.subarray(28)), decipher.final()]).toString("utf8");
}

function serialize(data: SessionData, token: string): string {
  const { anonSecret, issuance, ...rest } = data;
  const stored: StoredSession = {
    ...rest,
    anonSecretEnc: seal(WRAP_LABEL, anonSecret, token),
    ...(Object.keys(issuance).length > 0 ? { issuanceEnc: seal(ISSUANCE_WRAP_LABEL, JSON.stringify(issuance), token) } : {}),
  };
  return JSON.stringify(stored);
}

function deserialize(raw: string, token: string): SessionData {
  const { anonSecretEnc, issuanceEnc, ...rest } = storedSessionSchema.parse(JSON.parse(raw));
  return sessionSchema.parse({
    ...rest,
    anonSecret: open(WRAP_LABEL, anonSecretEnc, token),
    issuance: issuanceEnc ? JSON.parse(open(ISSUANCE_WRAP_LABEL, issuanceEnc, token)) : {},
  });
}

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

export async function createSession(opts: { studentVerified: boolean; issuance?: Record<string, string>; now?: number }): Promise<{
  token: string;
  data: SessionData;
}> {
  const now = opts.now ?? Date.now();
  const token = randomToken(32);
  const data: SessionData = {
    v: 2,
    verified: true,
    studentVerified: opts.studentVerified,
    anonSecret: randomToken(32),
    issuance: opts.issuance ?? {},
    sid: randomToken(16),
    csrf: randomToken(32),
    gpaBand: null,
    createdAt: now,
    expiresAt: now + TTL.sessionMaxSeconds * 1000,
    lastActiveAt: now,
    rotatedAt: now,
  };
  await withRedis((r) => r.set(tokenKey(token), serialize(data, token), "EX", ttlFor(data, now)));
  return { token, data };
}

export async function loadSession(token: string | undefined | null, now = Date.now()): Promise<LoadedSession | null> {
  if (!token || !isWellFormedToken(token, 32, 32)) return null;
  const key = tokenKey(token);
  const raw = await withRedis((r) => r.get(key));
  if (!raw) return null;
  let data: SessionData;
  try {
    // 旧形式（v1：anonSecret 平文）や改ざん・復号失敗はセッションを破棄して再認証を求める
    data = deserialize(raw, token);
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
        .set(tokenKey(newToken), serialize(data, newToken), "EX", ttlFor(data, now))
        .expire(key, ROTATION_GRACE_SECONDS)
        .exec(),
    );
    return { data, rotatedToken: newToken };
  }
  await withRedis((r) => r.set(key, serialize(data, token), "EX", ttlFor(data, now)));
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
  await withRedis((r) => r.set(tokenKey(effectiveToken), serialize(loaded.data, effectiveToken), "EX", ttlFor(loaded.data, now)));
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
