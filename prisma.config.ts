import { defineConfig } from "prisma/config";

// DATABASE_URL は環境変数から読み込む（.env を自動読込しない。scripts/with-env 等で明示的に与えること）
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
