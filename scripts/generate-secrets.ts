/**
 * 用途別の秘密鍵を生成して標準出力に表示する（ファイルには書き込まない）。
 * 使い方: pnpm secrets:generate >> .env   （.env は Git にコミットしないこと）
 */
import { randomBytes } from "node:crypto";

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

console.log(`# generated ${new Date().toISOString().slice(0, 10)} — 用途ごとに独立した 256-bit 鍵`);
for (const n of NAMES) console.log(`${n}=${randomBytes(32).toString("base64url")}`);
