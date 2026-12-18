import { z } from "zod";
import { validateLlmEndpoint } from "./llm-endpoint";

/**
 * 環境変数の検証。
 * - 本番では秘密鍵の未設定・短い鍵・開発用デフォルト値・用途間の使い回しを検出した場合に起動を拒否する。
 * - サーバー専用。クライアントコンポーネントから import しないこと。
 */

const SECRET_NAMES = [
  "OTP_HMAC_SECRET",
  "EMAIL_RATE_LIMIT_SECRET",
  "IP_RATE_LIMIT_SECRET",
  "SESSION_HMAC_SECRET",
  "ISSUANCE_TAG_SECRET",
  "REVIEW_RECEIPT_SECRET",
  "REPORT_NULLIFIER_SECRET",
  "ADMIN_SESSION_SECRET",
] as const;
export type SecretName = (typeof SECRET_NAMES)[number];

/** 本番で拒否する既知の開発用値・プレースホルダ */
const FORBIDDEN_SECRET_PATTERNS = [/^dev[-_]/i, /change[-_]?me/i, /^test[-_]/i, /example/i, /^x+$/i, /placeholder/i];
export const MIN_SECRET_BYTES = 32;

const boolFromEnv = z
  .enum(["true", "false", "1", "0"])
  .optional()
  .transform((v) => v === "true" || v === "1");

const envSchema = z.object({
  // 既定値を置かない。未設定のまま本番サーバーでツールを動かすと、開発用の緩い検証（短い鍵・小さいプライバシー閾値）で
  // 起動してしまうため、明示されない限り起動を拒否する（監査 ENV-01）
  NODE_ENV: z.enum(["development", "test", "production"], { error: "NODE_ENV must be set to development, test or production" }),
  APP_ORIGIN: z.url(),
  DATABASE_URL: z.string().min(1),
  REDIS_URL: z.string().min(1),
  ALLOWED_EMAIL_DOMAIN: z
    .string()
    .regex(/^[a-z0-9.-]+$/, "ALLOWED_EMAIL_DOMAIN must be lowercase ASCII")
    .default("shibaura-it.ac.jp"),
  /**
   * 学生用メールのローカル部の正規表現（^...$ で全体一致させる）。
   * 公式資料で確認できるまでは空のままにする。空の場合 STUDENT_VERIFICATION_MODE は "domain_only" となり、
   * UI 上は「大学メール認証済み」という限定的な意味でのみ表示する。
   */
  STUDENT_EMAIL_LOCAL_PART_PATTERN: z.string().optional().default(""),
  /** 本番でローカル部パターン未設定時に投稿を無効化するか（true 推奨） */
  REQUIRE_STUDENT_PATTERN_IN_PRODUCTION: z
    .enum(["true", "false", "1", "0"])
    .optional()
    .transform((v) => v === undefined || v === "true" || v === "1"),
  OTP_HMAC_SECRET: z.string(),
  EMAIL_RATE_LIMIT_SECRET: z.string(),
  IP_RATE_LIMIT_SECRET: z.string(),
  SESSION_HMAC_SECRET: z.string(),
  ISSUANCE_TAG_SECRET: z.string(),
  REVIEW_RECEIPT_SECRET: z.string(),
  REPORT_NULLIFIER_SECRET: z.string(),
  ADMIN_SESSION_SECRET: z.string(),
  MAIL_PROVIDER: z.enum(["smtp", "resend"]).default("smtp"),
  MAIL_API_KEY: z.string().optional().default(""),
  MAIL_FROM_ADDRESS: z.string().min(3),
  SMTP_HOST: z.string().optional().default("localhost"),
  SMTP_PORT: z.coerce.number().int().positive().optional().default(1025),
  SMTP_SECURE: boolFromEnv,
  /** 送信サービスの SMTP 認証（両方設定するか、両方空にする）。パスワードはログに出さない */
  SMTP_USER: z.string().optional().default(""),
  SMTP_PASSWORD: z.string().optional().default(""),
  PRIVACY_MIN_GROUP_SIZE: z.coerce.number().int().min(2).default(10),
  PRIVACY_MIN_CELL_SIZE: z.coerce.number().int().min(2).default(5),
  /** JSON: {"rpId":"reviews.example.org","rpName":"...","origin":"https://reviews.example.org"} */
  ADMIN_AUTH_CONFIG: z.string().min(2),
  /** Caddy 等の信頼済みリバースプロキシ経由の場合のみ true。X-Forwarded-For を信用する */
  TRUST_PROXY_HEADERS: boolFromEnv,
  /** 運営者の問い合わせ先（公開ページに表示） */
  OPERATOR_CONTACT: z.string().optional().default(""),

  // --- ローカル LLM による自由記述の意味的監査（docs/LLM_MODERATION.md） ---
  /** none: LLM 監査なし（自由記述は全件管理者審査）／ollama／openai_compatible（llama.cpp・vLLM 等）／mock（開発・テストのみ） */
  MODERATION_LLM_PROVIDER: z.enum(["none", "ollama", "openai_compatible", "mock"]).default("none"),
  MODERATION_LLM_URL: z.string().optional().default(""),
  /** 推論サーバーのサービス間認証（Bearer）。本番の openai_compatible では必須 */
  MODERATION_LLM_API_KEY: z.string().optional().default(""),
  MODERATION_LLM_MODEL: z.string().max(200).optional().default(""),
  /** 管理用のモデル識別情報（正確なリビジョン・量子化方式・GGUF の SHA-256） */
  MODERATION_LLM_MODEL_REVISION: z.string().max(200).optional().default(""),
  MODERATION_LLM_QUANTIZATION: z.string().max(50).optional().default(""),
  MODERATION_LLM_MODEL_SHA256: z
    .string()
    .regex(/^([0-9a-f]{64})?$/, "MODERATION_LLM_MODEL_SHA256 must be a lowercase hex SHA-256")
    .optional()
    .default(""),
  MODERATION_LLM_TIMEOUT_MS: z.coerce.number().int().min(1000).max(120000).default(20000),
  MODERATION_LLM_MAX_CONCURRENCY: z.coerce.number().int().min(1).max(16).default(1),
  MODERATION_LLM_QUEUE_SIZE: z.coerce.number().int().min(0).max(256).default(8),
  MODERATION_LLM_MAX_OUTPUT_TOKENS: z.coerce.number().int().min(128).max(2048).default(512),
  MODERATION_LLM_RETRIES: z.coerce.number().int().min(0).max(2).default(1),
  MODERATION_LLM_BREAKER_THRESHOLD: z.coerce.number().int().min(1).max(50).default(3),
  MODERATION_LLM_BREAKER_COOLDOWN_MS: z.coerce.number().int().min(1000).max(600000).default(30000),
  /** Qwen3 の思考モードを抑止する指示（/no_think）をプロンプトに付ける */
  MODERATION_LLM_NO_THINK: boolFromEnv,
  /** openai_compatible の構造化出力の指定方式。json_schema（OpenAI 互換・llama-server・vLLM）／json_object（llama-cpp-python 等） */
  MODERATION_LLM_RESPONSE_FORMAT: z.enum(["json_schema", "json_object"]).default("json_schema"),
});

export type AppEnv = z.infer<typeof envSchema> & {
  adminAuth: { rpId: string; rpName: string; origin: string };
  studentPattern: RegExp | null;
  studentVerificationMode: "pattern" | "domain_only";
  /** 投稿・閲覧を許可するか（本番で学生パターン未確認の場合は無効化） */
  studentFeaturesEnabled: boolean;
};

const adminAuthSchema = z.object({
  rpId: z.string().min(1),
  rpName: z.string().min(1),
  origin: z.url(),
});

export class EnvValidationError extends Error {
  constructor(public readonly problems: string[]) {
    super(`Invalid environment configuration:\n - ${problems.join("\n - ")}`);
    this.name = "EnvValidationError";
  }
}

/** base64/base64url/hex で表現された秘密鍵の実効バイト長を推定する */
export function estimateSecretBytes(secret: string): number {
  if (/^[0-9a-f]+$/i.test(secret) && secret.length % 2 === 0) return secret.length / 2;
  if (/^[A-Za-z0-9+/_-]+={0,2}$/.test(secret)) return Math.floor((secret.replace(/=+$/, "").length * 6) / 8);
  return Buffer.byteLength(secret, "utf8");
}

export function validateSecrets(raw: Record<string, string>, production: boolean): string[] {
  const problems: string[] = [];
  const seen = new Map<string, string>();
  for (const name of SECRET_NAMES) {
    const value = raw[name] ?? "";
    if (!value) {
      problems.push(`${name} is not set`);
      continue;
    }
    if (production) {
      if (estimateSecretBytes(value) < MIN_SECRET_BYTES) {
        problems.push(`${name} must contain at least ${MIN_SECRET_BYTES} bytes of entropy (use pnpm secrets:generate)`);
      }
      if (FORBIDDEN_SECRET_PATTERNS.some((p) => p.test(value))) {
        problems.push(`${name} looks like a development/placeholder value`);
      }
    } else if (value.length < 16) {
      problems.push(`${name} is too short (min 16 chars even in development)`);
    }
    const prev = seen.get(value);
    if (prev) problems.push(`${name} reuses the same value as ${prev}; secrets must be independent per purpose`);
    seen.set(value, name);
  }
  return problems;
}

export function parseEnv(source: NodeJS.ProcessEnv): AppEnv {
  const parsed = envSchema.safeParse(source);
  if (!parsed.success) {
    throw new EnvValidationError(parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`));
  }
  const env = parsed.data;
  const production = env.NODE_ENV === "production";
  const problems = validateSecrets(env as unknown as Record<string, string>, production);

  let adminAuth: AppEnv["adminAuth"] | undefined;
  try {
    adminAuth = adminAuthSchema.parse(JSON.parse(env.ADMIN_AUTH_CONFIG));
  } catch {
    problems.push("ADMIN_AUTH_CONFIG must be JSON with rpId, rpName, origin");
  }

  let studentPattern: RegExp | null = null;
  if (env.STUDENT_EMAIL_LOCAL_PART_PATTERN) {
    try {
      const src = env.STUDENT_EMAIL_LOCAL_PART_PATTERN;
      if (!src.startsWith("^") || !src.endsWith("$")) {
        problems.push("STUDENT_EMAIL_LOCAL_PART_PATTERN must be anchored with ^ and $");
      } else {
        studentPattern = new RegExp(src);
      }
    } catch {
      problems.push("STUDENT_EMAIL_LOCAL_PART_PATTERN is not a valid regular expression");
    }
  }

  if (env.MODERATION_LLM_PROVIDER === "ollama" || env.MODERATION_LLM_PROVIDER === "openai_compatible") {
    const p = validateLlmEndpoint(env.MODERATION_LLM_URL);
    if (p) problems.push(p);
    if (!env.MODERATION_LLM_MODEL) problems.push("MODERATION_LLM_MODEL is required when MODERATION_LLM_PROVIDER is set");
  }

  if (Boolean(env.SMTP_USER) !== Boolean(env.SMTP_PASSWORD)) problems.push("SMTP_USER and SMTP_PASSWORD must be set together");

  if (production) {
    // 開発・テスト用のモック判定器は本番で使えない
    if (env.MODERATION_LLM_PROVIDER === "mock") problems.push("MODERATION_LLM_PROVIDER=mock is not allowed in production");
    if (env.MODERATION_LLM_PROVIDER === "openai_compatible" && estimateSecretBytes(env.MODERATION_LLM_API_KEY) < MIN_SECRET_BYTES) {
      problems.push("MODERATION_LLM_API_KEY must be set (>= 32 bytes) for the inference server in production");
    }
    // ループバック（ブラウザ上の安全なコンテキスト）のみ http を許可：ローカルでの本番ビルド検証・E2E 用
    const origin = new URL(env.APP_ORIGIN);
    const loopback = origin.hostname === "localhost" || origin.hostname === "127.0.0.1";
    if (origin.protocol !== "https:" && !(origin.protocol === "http:" && loopback)) problems.push("APP_ORIGIN must use https in production");
    if (env.MAIL_PROVIDER === "resend" && !env.MAIL_API_KEY) problems.push("MAIL_API_KEY is required for resend");
    if (env.PRIVACY_MIN_GROUP_SIZE < 10) problems.push("PRIVACY_MIN_GROUP_SIZE must be >= 10 in production");
    if (env.PRIVACY_MIN_CELL_SIZE < 5) problems.push("PRIVACY_MIN_CELL_SIZE must be >= 5 in production");
    if (adminAuth && new URL(adminAuth.origin).origin !== origin.origin) problems.push("ADMIN_AUTH_CONFIG.origin must equal APP_ORIGIN");
  }

  if (problems.length > 0) throw new EnvValidationError(problems);

  return {
    ...env,
    adminAuth: adminAuth!,
    studentPattern,
    studentVerificationMode: studentPattern ? "pattern" : "domain_only",
    studentFeaturesEnabled: studentPattern !== null || !production || !env.REQUIRE_STUDENT_PATTERN_IN_PRODUCTION,
  };
}

let cached: AppEnv | null = null;

export function getEnv(): AppEnv {
  if (!cached) cached = parseEnv(process.env);
  return cached;
}

/** テスト専用：環境変数キャッシュのリセット */
export function resetEnvCacheForTests(): void {
  cached = null;
}
