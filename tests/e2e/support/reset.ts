/** E2E 用 DB と Redis を初期化する（*_test DB のみ） */
import { closeDbForTests, getDb } from "@/server/db/client";
import { closeRedisForTests, withRedis } from "@/server/redis/client";

async function reset() {
  if (!/_test$/.test(new URL(process.env.DATABASE_URL ?? "").pathname)) throw new Error("*_test DB only");
  const db = getDb();
  const tables = await db.$queryRaw<{ tablename: string }[]>`
    SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'`;
  await db.$executeRawUnsafe(`TRUNCATE ${tables.map((t) => `"${t.tablename}"`).join(", ")} RESTART IDENTITY CASCADE`);
  await withRedis((r) => r.flushdb());
  await closeDbForTests();
  await closeRedisForTests();
}

void reset().catch((e) => {
  console.error(e);
  process.exit(1);
});
