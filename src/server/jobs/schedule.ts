import { jstDateString } from "@/lib/dates";

/**
 * ワーカーのスケジュール判定（純粋関数）。
 * - 統計スナップショット：毎週月曜 04:00 JST 以降に 1 回。前回から 7 日を超えて空いた場合（月曜の取りこぼし）は曜日に関係なく実行（取りこぼし対策）。
 * - 保持期間処理：毎日 03:00 JST 以降に 1 回。
 */
export function dueJobs(now: Date, lastStatisticsDate: string | null, lastRetentionDate: string | null) {
  const jst = new Date(now.getTime() + 9 * 3600_000);
  const today = jstDateString(now);
  const hour = jst.getUTCHours();
  const isMonday = jst.getUTCDay() === 1;
  const daysSinceStats = lastStatisticsDate ? Math.floor((Date.parse(today) - Date.parse(lastStatisticsDate)) / 86400_000) : Infinity;
  return {
    statistics: lastStatisticsDate !== today && ((isMonday && hour >= 4) || daysSinceStats > 7),
    retention: lastRetentionDate !== today && hour >= 3,
  };
}
