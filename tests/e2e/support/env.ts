import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";

/**
 * E2E 用の環境変数。秘密鍵は初回に乱数生成して test-results/（Git 管理外）に保存し、
 * Playwright の各プロセス（設定・グローバルセットアップ・アプリ）で共有する。
 */
/**
 * ポートは固定しない。最初にこのモジュールを読み込んだプロセス（Playwright の親・負荷試験）が
 * OS に空きポートを割り当てさせ、process.env に書き込む。子プロセス（ワーカー・Web サーバー・SMTP シンク）は
 * 環境変数を継承するため同じ値を使う。明示的に E2E_APP_PORT 等を指定した場合はそれを使う。
 * 割り当てから待ち受けまでの間に他のプロセスが同じポートを取る競合は残るが、その場合 Playwright は
 * 「ポート使用中」で失敗する（別のサーバーにテストを流すことはない：reuseExistingServer: false）。
 */
function allocatePorts(): void {
  if (process.env.E2E_APP_PORT && process.env.E2E_SINK_SMTP_PORT && process.env.E2E_SINK_HTTP_PORT && process.env.E2E_LLM_PORT) return;
  const probe = `
    const net = require("node:net");
    const servers = [0, 1, 2, 3].map(() => net.createServer());
    Promise.all(servers.map((s) => new Promise((r) => s.listen(0, "127.0.0.1", () => r(s.address().port)))))
      .then((ports) => { process.stdout.write(ports.join(",")); servers.forEach((s) => s.close()); });
  `;
  const [app, smtp, http, llm] = execFileSync(process.execPath, ["-e", probe]).toString().split(",");
  process.env.E2E_APP_PORT ??= app;
  process.env.E2E_SINK_SMTP_PORT ??= smtp;
  process.env.E2E_SINK_HTTP_PORT ??= http;
  process.env.E2E_LLM_PORT ??= llm;
}
allocatePorts();

export const E2E_PORT = Number(process.env.E2E_APP_PORT);
export const E2E_ORIGIN = `http://localhost:${E2E_PORT}`;
export const SINK_SMTP_PORT = Number(process.env.E2E_SINK_SMTP_PORT);
export const SINK_HTTP_PORT = Number(process.env.E2E_SINK_HTTP_PORT);
/** 自由記述確認用の推論サーバーのスタブ（OpenAI 互換。tests/e2e/support/llm-stub.ts） */
export const LLM_STUB_PORT = Number(process.env.E2E_LLM_PORT);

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
  "MODERATION_LLM_API_KEY",
];

export function e2eEnv(): Record<string, string> {
  const saved: Record<string, string> = existsSync(FILE) ? JSON.parse(readFileSync(FILE, "utf8")) : {};
  // 保存済みの値を優先し、足りない鍵（後から追加したもの）だけ生成して保存し直す
  const secrets = { ...Object.fromEntries(NAMES.map((n) => [n, randomBytes(32).toString("base64url")])), ...saved };
  if (NAMES.some((n) => !saved[n])) {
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
    MODERATION_LLM_PROVIDER: "openai_compatible",
    MODERATION_LLM_URL: `http://127.0.0.1:${LLM_STUB_PORT}`,
    MODERATION_LLM_MODEL: "e2e-stub",
    MODERATION_LLM_TIMEOUT_MS: "5000",
  };
}
