import { existsSync } from "node:fs";
import { defineConfig } from "prisma/config";

// ローカル開発時のみ .env を読み込む。本番・CI ではプロセス環境変数の DATABASE_URL を使う。
if (process.env.NODE_ENV !== "production" && !process.env.DATABASE_URL && existsSync(".env")) {
  process.loadEnvFile(".env");
}

export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: {
    path: "prisma/migrations",
    seed: "tsx prisma/seed.ts",
  },
  datasource: {
    url: process.env.DATABASE_URL ?? "postgresql://invalid:invalid@127.0.0.1:1/invalid",
  },
});
