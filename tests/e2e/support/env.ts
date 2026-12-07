import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";

/**
 * E2E 用の環境変数。秘密鍵は初回に乱数生成して test-results/（Git 管理外）に保存し、
 * Playwright の各プロセス（設定・グローバルセットアップ・アプリ）で共有する。
 */
export const E2E_PORT = 3200;
export const E2E_ORIGIN = `http://localhost:${E2E_PORT}`;
export const SINK_SMTP_PORT = 2525;
export const SINK_HTTP_PORT = 2526;

const FILE = "test-results/.e2e-env.json";
const NAMES = [
  "OTP_HMAC_SECRET",
  "EMAIL_RATE_LIMIT_SECRET",
  "IP_RATE_LIMIT_SECRET",
  "SESSION_HMAC_SECRET",
  "REVIEW_NULLIFIER_SECRET",
  "REVIEW_RECEIPT_SECRET",
  "REPORT_NULLIFIER_SECRET",
  "ADMIN_SESSION_SECRET",
];

export function e2eEnv(): Record<string, string> {
  let secrets: Record<string, string>;
  if (existsSync(FILE)) secrets = JSON.parse(readFileSync(FILE, "utf8"));
  else {
    secrets = Object.fromEntries(NAMES.map((n) => [n, randomBytes(32).toString("base64url")]));
    mkdirSync("test-results", { recursive: true });
    writeFileSync(FILE, JSON.stringify(secrets), { mode: 0o600 });
  }
  return {
    ...secrets,
    APP_ORIGIN: E2E_ORIGIN,
    DATABASE_URL: process.env.TEST_DATABASE_URL ?? "postgresql://sit:sit_dev_password@localhost:5432/sit_reviews_test",
    REDIS_URL: process.env.E2E_REDIS_URL ?? "redis://localhost:6379/14",
    ALLOWED_EMAIL_DOMAIN: "shibaura-it.ac.jp",
    // テスト専用の架空パターン（大学の実際の形式を推測したものではない）
    STUDENT_EMAIL_LOCAL_PART_PATTERN: "^st[0-9]{6}$",
    MAIL_PROVIDER: "smtp",
    MAIL_FROM_ADDRESS: "no-reply@example.test",
    SMTP_HOST: "127.0.0.1",
    SMTP_PORT: String(SINK_SMTP_PORT),
    SMTP_SECURE: "false",
    PRIVACY_MIN_GROUP_SIZE: "10",
    PRIVACY_MIN_CELL_SIZE: "5",
    ADMIN_AUTH_CONFIG: JSON.stringify({ rpId: "localhost", rpName: "e2e", origin: E2E_ORIGIN }),
    TRUST_PROXY_HEADERS: "false",
    OPERATOR_CONTACT: "e2e@example.test",
  };
}
