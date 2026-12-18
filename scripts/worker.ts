/**
 * バックグラウンドワーカー（docker compose の worker サービス）。
 * 1 分ごとにスケジュールを確認し、統計スナップショット（週次）と保持期間処理（日次）を実行する。
 * 保持期間処理の後には発行記録の一括反映と挿入順の痕跡の除去（日次）、また 1 時間ごとに WAL の切り替えを行う（src/server/jobs/storage-hygiene.ts）。
 * 複数台起動しても二重実行しないよう Redis のロック（TTL 付き）を取る。
 */
import "./_env";
import { randomToken } from "@/lib/crypto";
import { getEnv } from "@/lib/config/env";
import { closeDbForTests } from "@/server/db/client";
import { dueJobs } from "@/server/jobs/schedule";
import { runRetention } from "@/server/jobs/retention";
import { rotateWal, scrubInsertionOrder } from "@/server/jobs/storage-hygiene";
import { logger } from "@/server/logger";
import { closeRedisForTests, withRedis } from "@/server/redis/client";
import { SETTING_KEYS, getSetting } from "@/server/repositories/settings-repository";
import { flushIssuanceRecords } from "@/server/services/credential-service";
import { runStatisticsSnapshot } from "@/server/services/statistics-service";

const LOCK_KEY = "job:lock";
const LOCK_TTL_S = 30 * 60;
const WAL_ROTATE_INTERVAL_MS = 60 * 60 * 1000;
let stopping = false;
let lastWalRotate = 0;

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
  const walDue = Date.now() - lastWalRotate >= WAL_ROTATE_INTERVAL_MS;
  if (!due.statistics && !due.retention && !walDue) return;
  await withLock(async () => {
    if (due.retention) {
      await runRetention();
      // 発行記録は登録時に DB へ書かず、ここで一括反映する（D-26）。その後に xmin・物理順を揃える
      await flushIssuanceRecords();
      await scrubInsertionOrder();
    }
    if (due.statistics) await runStatisticsSnapshot();
    // 削除・並べ替えの後に WAL を切り替えて、更新前の内容を含む WAL ファイルを早く消す
    if (walDue || due.retention) {
      await rotateWal();
      lastWalRotate = Date.now();
    }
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
