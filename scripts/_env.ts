import { existsSync } from "node:fs";

/** CLI 用：ローカル開発時のみ .env を読み込む（本番はプロセス環境変数を使用） */
if (process.env.NODE_ENV !== "production" && existsSync(".env")) {
  process.loadEnvFile(".env");
}
