/**
 * ジョブの手動実行: pnpm jobs:run statistics | retention
 */
import "./_env";
import { closeDbForTests } from "@/server/db/client";
import { runRetention } from "@/server/jobs/retention";
import { closeRedisForTests } from "@/server/redis/client";
import { runStatisticsSnapshot } from "@/server/services/statistics-service";

async function main() {
  const job = process.argv[2];
  if (job === "statistics") console.log(JSON.stringify(await runStatisticsSnapshot()));
  else if (job === "retention") console.log(JSON.stringify(await runRetention()));
  else {
    console.error("使い方: pnpm jobs:run statistics | retention");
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
