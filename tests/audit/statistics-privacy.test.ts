/**
 * 独立監査：統計的プライバシーの攻撃再現テスト（docs/PRIVACY_AUDIT.md §統計）。
 */
import { describe, expect, it } from "vitest";
import * as courseRoute from "@/app/api/courses/[id]/route";
import * as statsRoute from "@/app/api/offerings/[id]/statistics/route";
import { addDays, jstDate } from "@/lib/dates";
import { getDb } from "@/server/db/client";
import { runStatisticsSnapshot } from "@/server/services/statistics-service";
import { createOffering, insertPublishedReviews, login } from "../helpers/flows";
import { TestClient } from "../helpers/http";

type Rating = { mean: number; distribution: number[] } | null;
type Seg = { segment: string; available: boolean; reviewCountBand: string; effectiveSampleSize?: unknown; difficulty?: Rating; grades: unknown };
type Stats = { overall: Seg; segments: Seg[]; calculatedDate: string } | null;

async function offeringStats(c: TestClient, id: string) {
  return (await c.call<{ statistics: Stats }>(statsRoute.GET, { params: { id } })).json.statistics;
}

describe("STAT-01 公開統計から正確な件数を復元できない", () => {
  it("件数区間（10〜19件）の内側の正確な件数が effectiveSampleSize として漏れない", async () => {
    const a = await createOffering();
    await insertPublishedReviews(a.offering.id, 13, () => ({ qualityScore: 100 }));
    await runStatisticsSnapshot();
    const c = await login(new TestClient("198.51.100.61"));
    const s = (await offeringStats(c, a.offering.id))!;
    expect(s.overall.reviewCountBand).toBe("10〜19件");
    expect(JSON.stringify(s)).not.toMatch(/"effectiveSampleSize":13\b/);
  });
});

describe("STAT-02 週次スナップショットの差分から 1 件の回答を特定できない", () => {
  it("前回スナップショット後の新規投稿が少数（最小セル未満）の場合は公開統計を更新しない", async () => {
    const a = await createOffering();
    await insertPublishedReviews(a.offering.id, 20, () => ({ perceivedDifficulty: 3, qualityScore: 100 }));
    await runStatisticsSnapshot();
    const c = await login(new TestClient("198.51.100.62"));
    const before = (await offeringStats(c, a.offering.id))!;
    expect(before.overall.difficulty!.distribution).toEqual([0, 0, 100, 0, 0]);
    // 1 件だけ追加（難易度 5）
    await insertPublishedReviews(a.offering.id, 1, () => ({ perceivedDifficulty: 5, qualityScore: 100 }));
    await runStatisticsSnapshot(addDays(new Date(), 7));
    const after = (await offeringStats(c, a.offering.id))!;
    // 修正前：[0,0,95,0,5] となり「新しい 1 件は難易度 5」と分かる
    expect(after.overall.difficulty!.distribution).toEqual(before.overall.difficulty!.distribution);
  });
});

describe("STAT-03 年度横断集計と開講クラス集計の差分で非表示の開講クラスを逆算できない", () => {
  it("非表示（10 件未満）の開講クラスを含む年度横断集計と、表示中の開講クラス集計の両方は公開されない", async () => {
    const a = await createOffering({ endDaysAgo: 120 });
    const db = getDb();
    const today = jstDate();
    const b = await db.courseOffering.create({
      data: {
        courseId: a.course.id,
        academicYear: a.offering.academicYear - 1,
        semester: "SPRING",
        sectionCode: "-",
        campus: "OMIYA",
        officialFormat: "IN_PERSON",
        startDate: addDays(today, -600),
        endDate: addDays(today, -485),
        metadataStatus: "VERIFIED",
      },
    });
    await insertPublishedReviews(a.offering.id, 12, () => ({ perceivedDifficulty: 2, qualityScore: 100 }));
    await insertPublishedReviews(b.id, 3, () => ({ perceivedDifficulty: 5, qualityScore: 100 })); // 非表示であるべき少数クラス
    await runStatisticsSnapshot();
    const c = await login(new TestClient("198.51.100.63"));
    const off = (await offeringStats(c, a.offering.id))!;
    const course = (await c.call<{ crossYearStatistics: Stats }>(courseRoute.GET, { params: { id: a.course.id } })).json.crossYearStatistics!;
    const offeringVisible = off.overall.available;
    const crossVisible = course.overall.available;
    // 両方が公開されると、差し引きで 3 件のクラスの難易度（全員 5）が逆算できる
    expect(offeringVisible && crossVisible).toBe(false);
  });
});
