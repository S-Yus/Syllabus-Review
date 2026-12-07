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
for (const sig of ["SIGINT", "SIGTERM"] as const) process.on(sig, () => child.kill(sig));
child.on("exit", (code) => process.exit(code ?? 0));
