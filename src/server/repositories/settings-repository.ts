import { getDb } from "@/server/db/client";

export const SETTING_KEYS = {
  submissionsPaused: "submissions_paused",
  lastStatisticsRun: "last_statistics_run",
  lastRetentionRun: "last_retention_run",
} as const;

export async function getSetting<T>(key: string, fallback: T): Promise<T> {
  const row = await getDb().systemSetting.findUnique({ where: { key } });
  return row ? (row.value as T) : fallback;
}

export async function setSetting(key: string, value: unknown): Promise<void> {
  await getDb().systemSetting.upsert({
    where: { key },
    update: { value: value as object },
    create: { key, value: value as object },
  });
}

export async function isSubmissionsPaused(): Promise<boolean> {
  return getSetting<boolean>(SETTING_KEYS.submissionsPaused, false);
}
