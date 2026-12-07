import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type RegistrationResponseJSON,
} from "@simplewebauthn/server";
import { z } from "zod";
import { getEnv } from "@/lib/config/env";
import { hmacHex, isWellFormedToken, randomToken, sha256Hex } from "@/lib/crypto";
import { AppError, Errors } from "@/lib/errors";
import { getDb } from "@/server/db/client";
import { logger } from "@/server/logger";
import { withRedis } from "@/server/redis/client";
import { RedisKeys, TTL } from "@/server/redis/keys";

/**
 * 管理者認証（Passkey / WebAuthn）。学生用 OTP 認証とは完全に分離する。
 * - 公開登録機能はない。CLI (pnpm admin:create) で発行した 1 時間有効の登録トークンでのみ Passkey を登録できる
 * - 管理者セッションは Redis（学生セッションとは別キー空間・別秘密鍵）
 */

export const ADMIN_COOKIE = "__Host-sit_admin";

const adminSessionSchema = z.object({
  adminId: z.string(),
  username: z.string(),
  displayName: z.string(),
  csrf: z.string(),
  createdAt: z.number(),
  expiresAt: z.number(),
});
export type AdminSession = z.infer<typeof adminSessionSchema>;

function adminKey(token: string) {
  return RedisKeys.adminSession(hmacHex(getEnv().ADMIN_SESSION_SECRET, "admin-session-v1", [token]));
}

export function hashEnrollmentToken(token: string): string {
  return hmacHex(getEnv().ADMIN_SESSION_SECRET, "admin-enrollment-v1", [token]);
}

export async function loadAdminSession(token: string | null | undefined): Promise<AdminSession | null> {
  if (!token || !isWellFormedToken(token, 32, 32)) return null;
  const raw = await withRedis((r) => r.get(adminKey(token)));
  if (!raw) return null;
  const parsed = adminSessionSchema.safeParse(JSON.parse(raw));
  if (!parsed.success || parsed.data.expiresAt < Date.now()) return null;
  const admin = await getDb().adminUser.findUnique({ where: { id: parsed.data.adminId }, select: { disabled: true } });
  if (!admin || admin.disabled) {
    await withRedis((r) => r.del(adminKey(token)));
    return null;
  }
  return parsed.data;
}

async function createAdminSession(admin: { id: string; username: string; displayName: string }) {
  const token = randomToken(32);
  const now = Date.now();
  const data: AdminSession = {
    adminId: admin.id,
    username: admin.username,
    displayName: admin.displayName,
    csrf: randomToken(32),
    createdAt: now,
    expiresAt: now + TTL.adminSessionSeconds * 1000,
  };
  await withRedis((r) => r.set(adminKey(token), JSON.stringify(data), "EX", TTL.adminSessionSeconds));
  return { token, data };
}

export async function destroyAdminSession(token: string | null | undefined) {
  if (!token || !isWellFormedToken(token, 32, 32)) return;
  await withRedis((r) => r.del(adminKey(token)));
}

export function adminCookieHeader(token: string): string {
  return `${ADMIN_COOKIE}=${token}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${TTL.adminSessionSeconds}`;
}
export function clearAdminCookieHeader(): string {
  return `${ADMIN_COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0`;
}

// --- Challenge storage -------------------------------------------------------

const challengeSchema = z.object({
  type: z.enum(["register", "login"]),
  challenge: z.string(),
  adminId: z.string().optional(),
  tokenHash: z.string().optional(),
});

async function storeChallenge(data: z.infer<typeof challengeSchema>): Promise<string> {
  const id = randomToken(16);
  await withRedis((r) => r.set(RedisKeys.adminChallenge(id), JSON.stringify(data), "EX", TTL.adminChallengeSeconds));
  return id;
}

async function takeChallenge(id: unknown, type: "register" | "login") {
  if (typeof id !== "string" || !/^[A-Za-z0-9_-]{22}$/.test(id)) throw Errors.validation({ field: "challengeId" });
  const key = RedisKeys.adminChallenge(id);
  const raw = (await withRedis((r) => r.getdel(key))) as string | null;
  if (!raw) throw new AppError("BAD_REQUEST", 400, "認証の有効期限が切れました。やり直してください。");
  const parsed = challengeSchema.parse(JSON.parse(raw));
  if (parsed.type !== type) throw Errors.forbidden();
  return parsed;
}

// --- Enrollment (CLI-issued token only) -------------------------------------

export async function issueEnrollmentToken(adminId: string): Promise<string> {
  const token = randomToken(32);
  await getDb().adminEnrollmentToken.create({
    data: { adminId, tokenHash: hashEnrollmentToken(token), expiresAt: new Date(Date.now() + 3600_000) },
  });
  return token;
}

export async function createAdminWithEnrollmentToken(username: string, displayName: string) {
  const db = getDb();
  if (await db.adminUser.findUnique({ where: { username } })) throw new Error(`管理者 ${username} は既に存在します（--reissue を使用）`);
  const admin = await db.adminUser.create({ data: { username, displayName } });
  return { admin, token: await issueEnrollmentToken(admin.id) };
}

export async function beginRegistration(enrollmentToken: unknown) {
  if (!isWellFormedToken(enrollmentToken, 32, 32)) throw Errors.forbidden();
  const db = getDb();
  const tokenHash = hashEnrollmentToken(enrollmentToken);
  const record = await db.adminEnrollmentToken.findUnique({ where: { tokenHash }, include: { admin: true } });
  if (!record || record.usedAt || record.expiresAt < new Date() || record.admin.disabled) throw Errors.forbidden();
  const { adminAuth } = getEnv();
  const existing = await db.adminCredential.findMany({ where: { adminId: record.adminId } });
  const options = await generateRegistrationOptions({
    rpName: adminAuth.rpName,
    rpID: adminAuth.rpId,
    userName: record.admin.username,
    userDisplayName: record.admin.displayName,
    userID: new TextEncoder().encode(record.adminId),
    attestationType: "none",
    excludeCredentials: existing.map((c) => ({ id: c.id, transports: c.transports })),
    authenticatorSelection: { residentKey: "required", userVerification: "required" },
  });
  const challengeId = await storeChallenge({
    type: "register",
    challenge: options.challenge,
    adminId: record.adminId,
    tokenHash,
  });
  return { challengeId, options };
}

export async function finishRegistration(challengeId: unknown, response: unknown) {
  const ch = await takeChallenge(challengeId, "register");
  const db = getDb();
  const record = await db.adminEnrollmentToken.findUnique({ where: { tokenHash: ch.tokenHash! } });
  if (!record || record.usedAt || record.expiresAt < new Date()) throw Errors.forbidden();
  const { adminAuth } = getEnv();
  let verification;
  try {
    verification = await verifyRegistrationResponse({
      response: response as RegistrationResponseJSON,
      expectedChallenge: ch.challenge,
      expectedOrigin: adminAuth.origin,
      expectedRPID: adminAuth.rpId,
      requireUserVerification: true,
    });
  } catch {
    throw Errors.forbidden();
  }
  if (!verification.verified) throw Errors.forbidden();
  const info = verification.registrationInfo;
  await db.$transaction([
    db.adminCredential.create({
      data: {
        id: info.credential.id,
        adminId: ch.adminId!,
        publicKey: Buffer.from(info.credential.publicKey),
        counter: BigInt(info.credential.counter),
        transports: info.credential.transports ?? [],
        deviceType: info.credentialDeviceType,
        backedUp: info.credentialBackedUp,
      },
    }),
    db.adminEnrollmentToken.update({ where: { id: record.id }, data: { usedAt: new Date() } }),
  ]);
  const admin = await db.adminUser.findUniqueOrThrow({ where: { id: ch.adminId! } });
  logger.info("admin.passkey_registered", { outcome: "success" });
  return createAdminSession(admin);
}

// --- Login ------------------------------------------------------------------

export async function beginLogin() {
  const { adminAuth } = getEnv();
  const options = await generateAuthenticationOptions({ rpID: adminAuth.rpId, userVerification: "required" });
  const challengeId = await storeChallenge({ type: "login", challenge: options.challenge });
  return { challengeId, options };
}

export async function finishLogin(challengeId: unknown, response: unknown) {
  const ch = await takeChallenge(challengeId, "login");
  const resp = response as AuthenticationResponseJSON;
  if (!resp || typeof resp.id !== "string") throw Errors.forbidden();
  const db = getDb();
  const cred = await db.adminCredential.findUnique({ where: { id: resp.id }, include: { admin: true } });
  if (!cred || cred.admin.disabled) throw Errors.forbidden();
  const { adminAuth } = getEnv();
  let verification;
  try {
    verification = await verifyAuthenticationResponse({
      response: resp,
      expectedChallenge: ch.challenge,
      expectedOrigin: adminAuth.origin,
      expectedRPID: adminAuth.rpId,
      requireUserVerification: true,
      credential: {
        id: cred.id,
        publicKey: new Uint8Array(cred.publicKey),
        counter: Number(cred.counter),
        transports: cred.transports,
      },
    });
  } catch {
    throw Errors.forbidden();
  }
  if (!verification.verified) throw Errors.forbidden();
  await db.adminCredential.update({
    where: { id: cred.id },
    data: { counter: BigInt(verification.authenticationInfo.newCounter), lastUsedAt: new Date() },
  });
  logger.info("admin.login", { outcome: "success" });
  return createAdminSession(cred.admin);
}

/** 管理者用の監査記録（理由コード必須） */
export async function recordModerationAction(input: {
  adminId: string;
  targetType: string;
  targetId: string;
  action: string;
  reasonCode: string;
  note?: string | null;
}) {
  await getDb().moderationAction.create({ data: { ...input, note: input.note ?? null } });
}

export { sha256Hex };
