import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@/generated/prisma/client";
import { getEnv } from "@/lib/config/env";

const globalForPrisma = globalThis as unknown as { __sitPrisma?: PrismaClient };

export function getDb(): PrismaClient {
  if (!globalForPrisma.__sitPrisma) {
    const adapter = new PrismaPg({ connectionString: getEnv().DATABASE_URL });
    // クエリログは無効（パラメータに自由記述等が含まれるため）
    globalForPrisma.__sitPrisma = new PrismaClient({ adapter, log: [] });
  }
  return globalForPrisma.__sitPrisma;
}

export async function closeDbForTests(): Promise<void> {
  const db = globalForPrisma.__sitPrisma;
  globalForPrisma.__sitPrisma = undefined;
  if (db) await db.$disconnect();
}

export type Db = PrismaClient;
