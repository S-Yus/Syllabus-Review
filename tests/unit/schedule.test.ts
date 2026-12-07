import { describe, expect, it } from "vitest";
import { dueJobs } from "@/server/jobs/schedule";

// JST = UTC+9
const jst = (s: string) => new Date(`${s}+09:00`);

describe("ワーカーのスケジュール", () => {
  it("月曜 04:00 JST 以降に統計を 1 回実行", () => {
    expect(dueJobs(jst("2026-12-07T03:59:00"), "2026-11-30", "2026-12-07").statistics).toBe(false);
    expect(dueJobs(jst("2026-12-07T04:00:00"), "2026-11-30", "2026-12-07").statistics).toBe(true);
    expect(dueJobs(jst("2026-12-07T10:00:00"), "2026-12-07", "2026-12-07").statistics).toBe(false);
  });
  it("月曜以外は実行しない（月曜を取りこぼして 7 日を超えた場合を除く）", () => {
    expect(dueJobs(jst("2026-12-08T10:00:00"), "2026-12-07", "2026-12-08").statistics).toBe(false);
    expect(dueJobs(jst("2026-12-09T10:00:00"), "2026-12-01", "2026-12-09").statistics).toBe(true);
    expect(dueJobs(jst("2026-12-09T10:00:00"), null, "2026-12-09").statistics).toBe(true);
  });
  it("保持期間処理は毎日 03:00 JST 以降に 1 回", () => {
    expect(dueJobs(jst("2026-12-08T02:59:00"), "2026-12-07", "2026-12-07").retention).toBe(false);
    expect(dueJobs(jst("2026-12-08T03:00:00"), "2026-12-07", "2026-12-07").retention).toBe(true);
    expect(dueJobs(jst("2026-12-08T03:30:00"), "2026-12-07", "2026-12-08").retention).toBe(false);
  });
});
