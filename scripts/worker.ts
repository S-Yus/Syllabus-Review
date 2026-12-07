/**
 * バックグラウンドワーカー（docker compose の worker サービス）。
 * 1 分ごとにスケジュールを確認し、統計スナップショット（週次）と保持期間処理（日次）を実行する。
 * 複数台起動しても二重実行しないよう Redis のロック（TTL 付き）を取る。
 */
import "./_env";
import { randomToken } from "@/lib/crypto";
import { getEnv } from "@/lib/config/env";
import { closeDbForTests } from "@/server/db/client";
import { dueJobs } from "@/server/jobs/schedule";
import { runRetention } from "@/server/jobs/retention";
import { logger } from "@/server/logger";
import { closeRedisForTests, withRedis } from "@/server/redis/client";
import { SETTING_KEYS, getSetting } from "@/server/repositories/settings-repository";
import { runStatisticsSnapshot } from "@/server/services/statistics-service";

const LOCK_KEY = "job:lock";
const LOCK_TTL_S = 30 * 60;
let stopping = false;

async function withLock(fn: () => Promise<void>) {
  const owner = randomToken(16);
  const ok = await withRedis((r) => r.set(LOCK_KEY, owner, "EX", LOCK_TTL_S, "NX"));
  if (ok !== "OK") return;
  try {
    await fn();
  } finally {
    await withRedis((r) => r.eval("if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end", 1, LOCK_KEY, owner));
  }
}

async function tick() {
  const stats = await getSetting<{ date?: string } | null>(SETTING_KEYS.lastStatisticsRun, null);
  const ret = await getSetting<{ date?: string } | null>(SETTING_KEYS.lastRetentionRun, null);
  const due = dueJobs(new Date(), stats?.date ?? null, ret?.date ?? null);
  if (!due.statistics && !due.retention) return;
  await withLock(async () => {
    if (due.retention) await runRetention();
    if (due.statistics) await runStatisticsSnapshot();
  });
}

async function main() {
  getEnv(); // 起動時に環境変数を検証（不備があれば終了）
  logger.info("worker.start", { job: "worker" });
  const loop = async () => {
    while (!stopping) {
      try {
        await tick();
      } catch (e) {
        logger.error("worker.tick_failed", { job: "worker", errorName: (e as Error).name });
      }
      for (let i = 0; i < 60 && !stopping; i++) await new Promise((r) => setTimeout(r, 1000));
    }
  };
  await loop();
  await closeDbForTests();
  await closeRedisForTests();
}

for (const sig of ["SIGINT", "SIGTERM"] as const) process.on(sig, () => (stopping = true));
void main();
