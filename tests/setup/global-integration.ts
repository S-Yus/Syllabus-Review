import { execSync } from "node:child_process";
import { TEST_DATABASE_URL } from "./test-env";

/** 統合テスト用 DB にマイグレーションを適用する（開発用 DB には触れない） */
export default function setup() {
  if (!/_test\b|_test$/.test(new URL(TEST_DATABASE_URL).pathname)) {
    throw new Error("TEST_DATABASE_URL のデータベース名は *_test である必要があります");
  }
  execSync("npx prisma migrate deploy", { env: { ...process.env, DATABASE_URL: TEST_DATABASE_URL }, stdio: "pipe" });
}
