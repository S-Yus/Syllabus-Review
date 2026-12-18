import { resetEnvCacheForTests } from "@/lib/config/env";
import { closeDbForTests, getDb } from "@/server/db/client";
import { setMailProviderForTests } from "@/server/mail";
import { closeRedisForTests, withRedis } from "@/server/redis/client";
import { clearGroupCacheForTests } from "@/server/services/credential-service";

/** 全テーブルを空にし、テスト用 Redis DB を初期化する */
export async function resetState() {
  resetEnvCacheForTests();
  setMailProviderForTests(null);
  const db = getDb();
  const tables = await db.$queryRaw<{ tablename: string }[]>`
    SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'`;
  if (tables.length) {
    await db.$executeRawUnsafe(`TRUNCATE ${tables.map((t) => `"${t.tablename}"`).join(", ")} RESTART IDENTITY CASCADE`);
  }
  await withRedis((r) => r.flushdb());
  clearGroupCacheForTests();
}

export async function closeAll() {
  await closeDbForTests();
  await closeRedisForTests();
}
