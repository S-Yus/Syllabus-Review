/**
 * ジョブの手動実行: pnpm jobs:run statistics | retention | issuance-flush | storage-hygiene
 */
import "./_env";
import { closeDbForTests } from "@/server/db/client";
import { runRetention } from "@/server/jobs/retention";
import { rotateWal, scrubInsertionOrder } from "@/server/jobs/storage-hygiene";
import { flushIssuanceRecords } from "@/server/services/credential-service";
import { closeRedisForTests } from "@/server/redis/client";
import { runStatisticsSnapshot } from "@/server/services/statistics-service";

async function main() {
  const job = process.argv[2];
  if (job === "statistics") console.log(JSON.stringify(await runStatisticsSnapshot()));
  else if (job === "retention") console.log(JSON.stringify(await runRetention()));
  else if (job === "issuance-flush") console.log(JSON.stringify(await flushIssuanceRecords()));
  else if (job === "storage-hygiene") console.log(JSON.stringify({ scrub: await scrubInsertionOrder(), wal: await rotateWal() }));
  else {
    console.error("使い方: pnpm jobs:run statistics | retention | issuance-flush | storage-hygiene");
    process.exitCode = 2;
  }
}

main()
  .catch((e) => {
    console.error(`失敗しました: ${(e as Error).message}`);
    process.exitCode = 1;
  })
  .finally(async () => {
    await closeDbForTests();
    await closeRedisForTests();
  });
