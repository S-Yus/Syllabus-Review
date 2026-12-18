import rateLimits from "@config/rate-limits.json";
import { getEnv } from "@/lib/config/env";
import { constantTimeEqual, generateOtp, hmacHex, randomToken } from "@/lib/crypto";
import { AppError, Errors } from "@/lib/errors";
import { validateUniversityEmail } from "@/lib/validation/email";
import { buildOtpMail, getMailProvider } from "@/server/mail";
import { logger } from "@/server/logger";
import { withRedis } from "@/server/redis/client";
import { RedisKeys, TTL } from "@/server/redis/keys";
import { consumeRateLimits } from "@/server/redis/rate-limit";
import { DAY_SECONDS, shortTermIdentifier } from "@/server/redis/rotating-keys";
import { issuanceTagsForEmail } from "./credential-service";
import { createSession, type SessionData } from "./session-service";

/**
 * 大学メールアドレスによる OTP 認証。
 * - メールアドレスは処理中のみメモリ上に存在し、DB・Redis・ログに保存しない
 * - Redis に保存するのは challenge_id をキーとした OTP の HMAC と試行回数、学期ごとの発行記録の照合値（HMAC。D-26）のみ。
 *   照合値は認証成功時にセッションへ移し（トークン由来の鍵で暗号化）、チャレンジとともに 5 分で消える
 */

export const OTP_DIGITS = 8;
export const CHALLENGE_ID_RE = /^[A-Za-z0-9_-]{22}$/;
export const OTP_RE = /^\d{8}$/;

export interface RequestOtpInput {
  email: unknown;
  clientIp: string;
  previousChallengeId?: unknown;
}

export interface RequestOtpResult {
  challengeId: string;
  expiresInSeconds: number;
  resendAfterSeconds: number;
}

function otpHash(challengeId: string, otp: string): string {
  return hmacHex(getEnv().OTP_HMAC_SECRET, "otp-v1", [challengeId, otp]);
}

const EMAIL_REJECT_MESSAGE = "芝浦工業大学のメールアドレス（@shibaura-it.ac.jp）を正しい形式で入力してください。";

export async function requestOtp(input: RequestOtpInput): Promise<RequestOtpResult> {
  const env = getEnv();
  const production = env.NODE_ENV === "production";
  // 学生機能が無効（本番で学生形式が未確認）の間は、認証しても使える機能がないため認証メールを送らない。
  // 職員等を含む大学アドレスへの不要な送信・送信コスト攻撃を防ぐ（フェイルクローズ）。
  if (!env.studentFeaturesEnabled) {
    throw new AppError("STUDENT_ONLY", 503, "現在、学生向け機能は準備中のため認証を受け付けていません。");
  }
  const validation = validateUniversityEmail(input.email, {
    allowedDomain: env.ALLOWED_EMAIL_DOMAIN,
    studentPattern: env.studentPattern,
    // パターンが確認済みで設定されている場合、本番では学生形式以外を受け付けない
    requireStudentPattern: production && env.studentPattern !== null,
  });
  if (!validation.ok) {
    throw new AppError("EMAIL_REJECTED", 422, EMAIL_REJECT_MESSAGE, { reason: validation.reason });
  }

  const nowMs = Date.now();
  // 識別子は UTC の日付で切り替わる。前日の識別子でも同時に数え、日付の境目をまたいで上限が
  // リセットされないようにする（監査 ABUSE-05。前日の窓は最初の要求から最長 24 時間で自然に消える）
  const [emailId, emailIdPrevDay, ipId] = await Promise.all([
    shortTermIdentifier("email", env.EMAIL_RATE_LIMIT_SECRET, validation.normalized, nowMs),
    shortTermIdentifier("email", env.EMAIL_RATE_LIMIT_SECRET, validation.normalized, nowMs - DAY_SECONDS * 1000),
    shortTermIdentifier("ip", env.IP_RATE_LIMIT_SECRET, input.clientIp, nowMs),
  ]);
  const limit = await consumeRateLimits([
    { scope: "otp", subject: emailId, rules: rateLimits.otpRequest.perEmail },
    { scope: "otp", subject: emailIdPrevDay, rules: rateLimits.otpRequest.perEmail },
    { scope: "otp", subject: ipId, rules: rateLimits.otpRequest.perIp },
    { scope: "otp", subject: "global", rules: rateLimits.otpRequest.global },
  ]);
  if (!limit.allowed) throw Errors.rateLimited(limit.retryAfterSeconds);

  // 再送時は旧チャレンジを無効化する
  if (typeof input.previousChallengeId === "string" && CHALLENGE_ID_RE.test(input.previousChallengeId)) {
    const prevKey = RedisKeys.otpChallenge(input.previousChallengeId);
    await withRedis((r) => r.del(prevKey));
  }

  const challengeId = randomToken(16); // 128bit
  const otp = generateOtp(OTP_DIGITS);
  const key = RedisKeys.otpChallenge(challengeId);
  await withRedis((r) =>
    r
      .multi()
      .hset(key, {
        h: otpHash(challengeId, otp),
        attempts: "0",
        student: validation.matchesStudentPattern ? "1" : "0",
        iss: JSON.stringify(issuanceTagsForEmail(validation.normalized)),
      })
      .expire(key, TTL.otpSeconds)
      .exec(),
  );

  try {
    await getMailProvider().send(buildOtpMail(validation.normalized, otp));
  } catch (e) {
    // 送信失敗時はチャレンジを無効化し、認証を成立させない
    await withRedis((r) => r.del(key)).catch(() => undefined);
    logger.warn("auth.otp_send_failed", { provider: getMailProvider().name, errorName: (e as Error)?.name });
    throw new AppError("MAIL_SEND_FAILED", 502, "認証メールを送信できませんでした。時間をおいて再度お試しください。");
  }
  logger.info("auth.otp_requested", { outcome: "sent" });
  return { challengeId, expiresInSeconds: TTL.otpSeconds, resendAfterSeconds: 60 };
}

/**
 * 試行回数を先に加算して OTP ハッシュを取得する（並列総当たりでも比較回数は上限を超えない）。
 * 上限超過時はチャレンジを削除せず拒否のみ行う：先行して予約済みの（上限内の）照合を無効化しないため。
 * チャレンジは TTL（5 分）で自動失効する。
 */
const RESERVE_ATTEMPT_LUA = `
local h = redis.call('HGET', KEYS[1], 'h')
if not h then return {0} end
local attempts = redis.call('HINCRBY', KEYS[1], 'attempts', 1)
if attempts > tonumber(ARGV[1]) then
  return {2}
end
local student = redis.call('HGET', KEYS[1], 'student')
local iss = redis.call('HGET', KEYS[1], 'iss') or '{}'
return {1, h, attempts, student, iss}
`;

/** 検証済みハッシュが一致する場合のみ削除（CAS）。並列リクエストのうち 1 つだけが成功する */
const CONSUME_LUA = `
local h = redis.call('HGET', KEYS[1], 'h')
if h and h == ARGV[1] then
  redis.call('DEL', KEYS[1])
  return 1
end
return 0
`;

export interface VerifyOtpInput {
  challengeId: unknown;
  otp: unknown;
  clientIp: string;
}

const INVALID_OR_EXPIRED = () =>
  new AppError("OTP_EXPIRED", 400, "認証コードが無効か、有効期限が切れています。もう一度コードを送信してください。");

export async function verifyOtp(input: VerifyOtpInput): Promise<{ token: string; data: SessionData }> {
  const env = getEnv();
  if (typeof input.challengeId !== "string" || !CHALLENGE_ID_RE.test(input.challengeId)) {
    throw Errors.validation({ field: "challengeId" });
  }
  if (typeof input.otp !== "string" || !OTP_RE.test(input.otp)) {
    throw Errors.validation({ field: "otp" }, "8桁の数字を入力してください。");
  }
  const ipId = await shortTermIdentifier("ip", env.IP_RATE_LIMIT_SECRET, input.clientIp);
  const limit = await consumeRateLimits([{ scope: "otpv", subject: ipId, rules: rateLimits.otpVerify.perIp }]);
  if (!limit.allowed) throw Errors.rateLimited(limit.retryAfterSeconds);

  const key = RedisKeys.otpChallenge(input.challengeId);
  const max = rateLimits.otpVerify.perChallengeMaxAttempts;
  const reserved = (await withRedis((r) => r.eval(RESERVE_ATTEMPT_LUA, 1, key, String(max)))) as [
    number,
    string?,
    number?,
    string?,
    string?,
  ];
  if (reserved[0] === 0) throw INVALID_OR_EXPIRED();
  if (reserved[0] === 2) {
    throw new AppError("OTP_LOCKED", 400, "試行回数の上限に達しました。もう一度コードを送信してください。");
  }
  const storedHash = reserved[1] ?? "";
  const attempts = Number(reserved[2] ?? max);
  const candidate = otpHash(input.challengeId, input.otp);

  if (!constantTimeEqual(storedHash, candidate)) {
    if (attempts >= max) {
      throw new AppError("OTP_LOCKED", 400, "試行回数の上限に達しました。もう一度コードを送信してください。");
    }
    logger.info("auth.otp_verify", { outcome: "mismatch" });
    throw new AppError("OTP_INVALID", 400, "認証コードが正しくありません。", { remainingAttempts: max - attempts });
  }

  const consumed = Number(await withRedis((r) => r.eval(CONSUME_LUA, 1, key, storedHash)));
  if (consumed !== 1) throw INVALID_OR_EXPIRED(); // 並列リクエストで既に消費済み

  let issuance: Record<string, string> = {};
  try {
    issuance = JSON.parse(reserved[4] ?? "{}") as Record<string, string>;
  } catch {
    issuance = {};
  }
  const session = await createSession({ studentVerified: reserved[3] === "1", issuance });
  logger.info("auth.otp_verify", { outcome: "success" });
  return session;
}
