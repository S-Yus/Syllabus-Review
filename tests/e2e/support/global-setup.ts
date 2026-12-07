import { execSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { e2eEnv } from "./env";

/** E2E 用 DB を初期化し、架空データを投入、管理者の登録トークンを発行する */
export default async function globalSetup() {
  const extra = e2eEnv();
  const env = { ...process.env, ...extra, NODE_ENV: "test" } as NodeJS.ProcessEnv;
  if (!/_test$/.test(new URL(extra.DATABASE_URL!).pathname)) throw new Error("E2E は *_test データベースでのみ実行できます");
  execSync("npx prisma migrate deploy", { env, stdio: "pipe" });
  execSync("npx tsx tests/e2e/support/reset.ts", { env, stdio: "inherit" });
  execSync("npx tsx prisma/seed.ts", { env, stdio: "pipe" });
  const out = execSync('npx tsx scripts/admin-create.ts e2e_admin "E2E管理者"', { env }).toString();
  const token = out.match(/登録トークン[^:]*: ([A-Za-z0-9_-]{43})/)?.[1];
  if (!token) throw new Error("登録トークンを取得できませんでした");
  writeFileSync("test-results/.e2e-admin-token", token, { mode: 0o600 });
}
