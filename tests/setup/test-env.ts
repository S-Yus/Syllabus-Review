/** テスト用の環境変数（架空の値のみ。本番の秘密鍵・実在のメールアドレスは使わない） */
export const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL ?? "postgresql://sit:sit_dev_password@localhost:5432/sit_reviews_test";
export const TEST_REDIS_URL = process.env.TEST_REDIS_URL ?? "redis://localhost:6379/15";
export const TEST_ORIGIN = "http://localhost:3000";
/** テスト専用の架空パターン（大学の実際の形式を推測したものではない） */
export const TEST_STUDENT_PATTERN = "^st[0-9]{6}$";

export function applyTestEnv() {
  Object.assign(process.env, {
    NODE_ENV: "test",
    APP_ORIGIN: TEST_ORIGIN,
    DATABASE_URL: TEST_DATABASE_URL,
    REDIS_URL: TEST_REDIS_URL,
    ALLOWED_EMAIL_DOMAIN: "shibaura-it.ac.jp",
    STUDENT_EMAIL_LOCAL_PART_PATTERN: TEST_STUDENT_PATTERN,
    OTP_HMAC_SECRET: "test-otp-hmac-secret-0001-abcdefghijkl",
    EMAIL_RATE_LIMIT_SECRET: "test-email-rl-secret-0002-abcdefghijkl",
    IP_RATE_LIMIT_SECRET: "test-ip-rl-secret-0003-abcdefghijklmno",
    SESSION_HMAC_SECRET: "test-session-secret-0004-abcdefghijklm",
    REVIEW_NULLIFIER_SECRET: "test-nullifier-secret-0005-abcdefghij",
    REVIEW_RECEIPT_SECRET: "test-receipt-secret-0006-abcdefghijkl",
    REPORT_NULLIFIER_SECRET: "test-report-null-secret-0007-abcdefgh",
    ADMIN_SESSION_SECRET: "test-admin-session-secret-0008-abcdef",
    MAIL_PROVIDER: "smtp",
    MAIL_FROM_ADDRESS: "no-reply@example.test",
    PRIVACY_MIN_GROUP_SIZE: "10",
    PRIVACY_MIN_CELL_SIZE: "5",
    ADMIN_AUTH_CONFIG: JSON.stringify({ rpId: "localhost", rpName: "test", origin: TEST_ORIGIN }),
    TRUST_PROXY_HEADERS: "true",
  });
}
