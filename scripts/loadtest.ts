/**
 * 負荷試験（ローカル専用）
 *
 *   pnpm build && pnpm loadtest [--users 50] [--duration 60] [--think-ms 300]
 *
 * - 本番ビルド（standalone）を *_test DB・専用 Redis DB・ローカル SMTP シンクで起動し、架空データで計測する。
 *   本番環境や外部ホストへは接続しない（ループバック以外の宛先は拒否）。
 * - 各仮想ユーザーは実際の OTP 認証（メール送信→コード入力）でログインし、検索・科目詳細・統計・
 *   レビュー一覧・ページ表示を繰り返し、最後に 1 件レビューを投稿する。
 * - 仮想ユーザーごとに異なるクライアント IP をベンチマーク用アドレス帯（198.18.0.0/15, RFC 2544）で模擬する
 *   （IP 単位のレート制限を全員で共有しないため。サーバーは TRUST_PROXY_HEADERS=true で起動する）。
 * - 結果は計測値のみを test-results/loadtest-*.json に保存し、Markdown の表を標準出力に出す。
 */
// 負荷試験クライアントは多数の API 応答を緩く扱うため、このファイルに限り any を許可する
/* eslint-disable @typescript-eslint/no-explicit-any */
import { spawn, execSync, type ChildProcess } from "node:child_process";
import { cpSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { cpus, totalmem } from "node:os";
import { E2E_PORT, e2eEnv, SINK_HTTP_PORT } from "../tests/e2e/support/env";
import { validFields } from "../tests/helpers/fixtures";

const args = new Map<string, string>();
for (let i = 2; i < process.argv.length; i += 2) args.set(process.argv[i]!.replace(/^--/, ""), process.argv[i + 1] ?? "");
const USERS = Number(args.get("users") ?? 50);
const DURATION_S = Number(args.get("duration") ?? 60);
const THINK_MS = Number(args.get("think-ms") ?? 300);
// ポートは OS が割り当てた空きポート（tests/e2e/support/env.ts）。固定ポートの競合で失敗しないようにする
const PORT = E2E_PORT;
const BASE = `http://127.0.0.1:${PORT}`;
const ORIGIN = `http://localhost:${PORT}`;

type Sample = { name: string; ms: number; status: number };
const samples: Sample[] = [];

function env(): NodeJS.ProcessEnv {
  return {
    ...process.env,
    ...e2eEnv(),
    APP_ORIGIN: ORIGIN,
    ADMIN_AUTH_CONFIG: JSON.stringify({ rpId: "localhost", rpName: "load", origin: ORIGIN }),
    REDIS_URL: process.env.LOAD_REDIS_URL ?? "redis://localhost:6379/13",
    TRUST_PROXY_HEADERS: "true",
  };
}

class Client {
  cookies = new Map<string, string>();
  csrf: string | null = null;
  constructor(readonly ip: string) {}

  async req(name: string, method: string, path: string, body?: unknown, expectJson = true): Promise<{ status: number; json: any }> {
    const headers: Record<string, string> = { "X-Forwarded-For": this.ip, Origin: ORIGIN, "Sec-Fetch-Site": "same-origin" };
    if (this.cookies.size) headers.Cookie = [...this.cookies].map(([k, v]) => `${k}=${v}`).join("; ");
    if (body !== undefined) headers["Content-Type"] = "application/json";
    if (this.csrf && method !== "GET") headers["X-CSRF-Token"] = this.csrf;
    const t0 = performance.now();
    let status = 0;
    let json: any = null;
    try {
      const res = await fetch(BASE + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), redirect: "manual" });
      status = res.status;
      for (const c of res.headers.getSetCookie()) {
        const [kv] = c.split(";");
        const i = kv!.indexOf("=");
        this.cookies.set(kv!.slice(0, i), kv!.slice(i + 1));
      }
      const text = await res.text();
      if (expectJson && text) json = JSON.parse(text);
    } catch {
      status = 0;
    }
    samples.push({ name, ms: performance.now() - t0, status });
    return { status, json };
  }
}

async function fetchOtp(email: string): Promise<string> {
  for (let i = 0; i < 100; i++) {
    const r = await fetch(`http://127.0.0.1:${SINK_HTTP_PORT}/latest?to=${encodeURIComponent(email)}`);
    const j = (await r.json()) as { latest: string | null };
    if (j.latest) {
      const raw = j.latest.replace(/=\r?\n/g, "");
      const direct = raw.match(/認証コード: (\d{8})/)?.[1];
      if (direct) return direct;
      const b = raw.split(/\r?\n\r?\n/).slice(1).join("\n");
      const code = Buffer.from(b.replace(/[^A-Za-z0-9+/=]/g, ""), "base64").toString("utf8").match(/\b(\d{8})\b/)?.[1];
      if (code) return code;
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("OTP not received");
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const pick = <T,>(a: T[]) => a[Math.floor(Math.random() * a.length)]!;

async function virtualUser(n: number, courseIds: string[], reviewOffering: string, deadline: number) {
  const c = new Client(`198.18.${Math.floor(n / 250)}.${(n % 250) + 1}`);
  const email = `st${String(300000 + n).padStart(6, "0")}@shibaura-it.ac.jp`;
  const r1 = await c.req("POST /api/auth/request-otp", "POST", "/api/auth/request-otp", { email });
  if (r1.status !== 200) return { ok: false, stage: `request-otp ${r1.status}` };
  const otp = await fetchOtp(email);
  const r2 = await c.req("POST /api/auth/verify-otp", "POST", "/api/auth/verify-otp", { challengeId: r1.json.challengeId, otp });
  if (r2.status !== 200) return { ok: false, stage: `verify-otp ${r2.status}` };
  c.csrf = r2.json.csrfToken;
  await c.req("PATCH /api/session/preferences", "PATCH", "/api/session/preferences", { gpaBand: "FROM_3_0_TO_3_4" });

  const fs = await c.req("POST /api/reviews/form-session", "POST", "/api/reviews/form-session", { offeringId: reviewOffering });
  const words = ["数学", "情報", "物理", "設計", "演習", "工学", ""];
  while (Date.now() < deadline) {
    await c.req("GET /api/session", "GET", "/api/session");
    await c.req("GET /api/courses?q=", "GET", `/api/courses?q=${encodeURIComponent(pick(words))}`);
    const cid = pick(courseIds);
    const cd = await c.req("GET /api/courses/:id", "GET", `/api/courses/${cid}`);
    const offs: { id: string }[] = cd.json?.offerings ?? [];
    if (offs.length) {
      const oid = pick(offs).id;
      await c.req("GET /api/offerings/:id/statistics", "GET", `/api/offerings/${oid}/statistics?segment=ALL`);
      await c.req("GET /api/offerings/:id/reviews", "GET", `/api/offerings/${oid}/reviews`);
    }
    await c.req("GET /courses/:id (SSR)", "GET", `/courses/${cid}`, undefined, false);
    if (THINK_MS) await sleep(THINK_MS * (0.5 + Math.random()));
  }
  if (fs.status === 200) {
    const res = await c.req("POST /api/reviews", "POST", "/api/reviews", {
      ...validFields({ perceivedDifficulty: 1 + (n % 5), workloadRating: 1 + ((n * 3) % 5) }),
      offeringId: reviewOffering,
      formId: fs.json.formId,
      clientNonce: randomBytes(32).toString("base64url"),
      confirmations: { attended: true, fromExperience: true, noPersonalInfo: true, noExamContent: true, agreeGuidelines: true },
    });
    if (res.status !== 200 && res.status !== 201) return { ok: false, stage: `review ${res.status}:${res.json?.error?.code}` };
  }
  return { ok: true, stage: "done" };
}

function pct(sorted: number[], p: number) {
  if (!sorted.length) return 0;
  return sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)]!;
}

async function waitFor(url: string, ms: number) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try {
      if ((await fetch(url)).ok) return;
    } catch {
      /* retry */
    }
    await sleep(250);
  }
  throw new Error(`timeout waiting for ${url}`);
}

async function main() {
  if (!existsSync(".next/standalone/server.js")) throw new Error("先に pnpm build を実行してください");
  const e = env();
  if (!/_test$/.test(new URL(e.DATABASE_URL!).pathname)) throw new Error("*_test DB でのみ実行できます");
  if (!/^redis:\/\/(localhost|127\.0\.0\.1)/.test(e.REDIS_URL!)) throw new Error("ローカル Redis でのみ実行できます");

  console.error("== DB 準備（架空データ投入）");
  const setupEnv = { ...e, NODE_ENV: "test" } as NodeJS.ProcessEnv;
  execSync("npx prisma migrate deploy", { env: setupEnv, stdio: "pipe" });
  execSync("npx tsx tests/e2e/support/reset.ts", { env: setupEnv, stdio: "inherit" });
  execSync("npx tsx prisma/seed.ts", { env: setupEnv, stdio: "pipe" });

  const procs: ChildProcess[] = [];
  const stop = () => procs.forEach((p) => p.kill("SIGTERM"));
  process.on("exit", stop);
  // Ctrl+C・SIGTERM でも子プロセス（SMTP シンク・アプリ）を止めてから終了する
  for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(sig, () => process.exit(130));
  // npx を介さず直接起動する（終了時に子プロセスが残らないように）
  procs.push(spawn(process.execPath, ["--import", "tsx", "tests/e2e/support/mail-sink.ts"], { stdio: "ignore" }));
  cpSync(".next/static", ".next/standalone/.next/static", { recursive: true });
  if (existsSync("public")) cpSync("public", ".next/standalone/public", { recursive: true });
  procs.push(
    spawn(process.execPath, ["server.js"], {
      cwd: ".next/standalone",
      stdio: "ignore", // アプリログは計測対象外（ログ内容は tests/security で検証済み）
      env: { ...e, NODE_ENV: "production", PORT: String(PORT), HOSTNAME: "127.0.0.1" },
    }),
  );
  await waitFor(`http://127.0.0.1:${SINK_HTTP_PORT}/health`, 30_000);
  await waitFor(`${BASE}/api/health`, 60_000);

  // 対象 ID の取得（1 ユーザーでログインして一覧を取得）
  const probe = new Client("198.19.0.1");
  const pe = "st299999@shibaura-it.ac.jp";
  const p1 = await probe.req("probe", "POST", "/api/auth/request-otp", { email: pe });
  const p2 = await probe.req("probe", "POST", "/api/auth/verify-otp", { challengeId: p1.json.challengeId, otp: await fetchOtp(pe) });
  probe.csrf = p2.json.csrfToken;
  const list = await probe.req("probe", "GET", "/api/courses?q=&pageSize=50");
  const courseIds: string[] = list.json.items.map((i: { course: { id: string } }) => i.course.id);
  let reviewOffering = "";
  for (const id of courseIds) {
    const d = await probe.req("probe", "GET", `/api/courses/${id}`);
    const o = (d.json.offerings as { id: string; academicYear: number; semester: string }[]).find((x) => x.academicYear === 2025);
    if (o) {
      reviewOffering = o.id;
      break;
    }
  }
  samples.length = 0;
  if (!reviewOffering) throw new Error("投稿対象の開講クラスが見つかりません");

  console.error(`== 計測開始：${USERS} 仮想ユーザー × ${DURATION_S} 秒（思考時間 平均 ${THINK_MS}ms）`);
  const t0 = Date.now();
  const deadline = t0 + DURATION_S * 1000;
  const results = await Promise.all(Array.from({ length: USERS }, (_, i) => virtualUser(i, courseIds, reviewOffering, deadline)));
  const elapsedS = (Date.now() - t0) / 1000;
  stop();

  const byName = new Map<string, Sample[]>();
  for (const s of samples) byName.set(s.name, [...(byName.get(s.name) ?? []), s]);
  const rows = [...byName].map(([name, ss]) => {
    const ms = ss.map((s) => s.ms).sort((a, b) => a - b);
    const errors = ss.filter((s) => s.status === 0 || s.status >= 500).length;
    const statuses: Record<string, number> = {};
    for (const s of ss) statuses[s.status] = (statuses[s.status] ?? 0) + 1;
    return { name, count: ss.length, errors, statuses, p50: pct(ms, 50), p95: pct(ms, 95), p99: pct(ms, 99), max: ms.at(-1) ?? 0 };
  });
  const all = samples.map((s) => s.ms).sort((a, b) => a - b);
  const summary = {
    measuredAt: new Date().toISOString(),
    machine: { cpus: cpus().length, cpuModel: cpus()[0]?.model, memGiB: Math.round(totalmem() / 2 ** 30), node: process.version },
    config: { users: USERS, durationS: DURATION_S, thinkMs: THINK_MS, target: "standalone production build on loopback, *_test DB" },
    elapsedS,
    totalRequests: samples.length,
    throughputRps: samples.length / elapsedS,
    overall: { p50: pct(all, 50), p95: pct(all, 95), p99: pct(all, 99), max: all.at(-1) ?? 0 },
    serverErrors: samples.filter((s) => s.status === 0 || s.status >= 500).length,
    users: { ok: results.filter((r) => r.ok).length, failed: results.filter((r) => !r.ok).map((r) => r.stage) },
    endpoints: rows,
  };
  mkdirSync("test-results", { recursive: true });
  const file = `test-results/loadtest-${summary.measuredAt.replace(/[:.]/g, "-")}.json`;
  writeFileSync(file, JSON.stringify(summary, null, 2));

  const f = (n: number) => n.toFixed(1);
  console.log(`\n計測日時: ${summary.measuredAt} / 実行環境: ${summary.machine.cpus} vCPU, ${summary.machine.memGiB} GiB, Node ${summary.machine.node}`);
  console.log(`仮想ユーザー ${USERS}（成功 ${summary.users.ok}）/ 経過 ${f(elapsedS)} 秒 / 総リクエスト ${samples.length} / ${f(summary.throughputRps)} req/s / 5xx・接続失敗 ${summary.serverErrors}`);
  console.log(`全体レイテンシ(ms): p50 ${f(summary.overall.p50)} / p95 ${f(summary.overall.p95)} / p99 ${f(summary.overall.p99)} / max ${f(summary.overall.max)}\n`);
  console.log("| エンドポイント | 件数 | 5xx/失敗 | ステータス | p50 ms | p95 ms | p99 ms | max ms |");
  console.log("|---|---:|---:|---|---:|---:|---:|---:|");
  for (const r of rows)
    console.log(`| ${r.name} | ${r.count} | ${r.errors} | ${Object.entries(r.statuses).map(([k, v]) => `${k}:${v}`).join(" ")} | ${f(r.p50)} | ${f(r.p95)} | ${f(r.p99)} | ${f(r.max)} |`);
  if (summary.users.failed.length) console.log(`\n失敗した仮想ユーザー: ${summary.users.failed.join(", ")}`);
  console.log(`\n結果ファイル: ${file}`);
  process.exit(0);
}

void main().catch((e) => {
  console.error(e);
  process.exit(1);
});
