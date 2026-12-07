/** 本番ビルド（standalone）を E2E 用の環境変数で起動する */
import { spawn } from "node:child_process";
import { cpSync, existsSync } from "node:fs";
import { E2E_PORT, e2eEnv } from "./env";

const root = ".next/standalone";
if (!existsSync(`${root}/server.js`)) throw new Error("先に pnpm build を実行してください");
cpSync(".next/static", `${root}/.next/static`, { recursive: true });
if (existsSync("public")) cpSync("public", `${root}/public`, { recursive: true });

const child = spawn(process.execPath, ["server.js"], {
  cwd: root,
  stdio: "inherit",
  env: { ...process.env, ...e2eEnv(), NODE_ENV: "production", PORT: String(E2E_PORT), HOSTNAME: "127.0.0.1" },
});
// 親が終了・中断されたら必ず子（server.js）も止める。Playwright は Web サーバーをプロセスグループごと停止するが、
// 手動実行や SIGHUP でも孤児プロセスがポートを握り続けないようにする。
for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(sig, () => child.kill(sig));
process.on("exit", () => child.kill("SIGTERM"));
child.on("exit", (code) => process.exit(code ?? 0));
