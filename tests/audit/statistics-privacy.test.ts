/**
 * 独立監査：統計的プライバシーの攻撃再現テスト（docs/PRIVACY_AUDIT.md §統計）。
 */
import { describe, expect, it } from "vitest";
import * as courseRoute from "@/app/api/courses/[id]/route";
import * as statsRoute from "@/app/api/offerings/[id]/statistics/route";
import { addDays, jstDate } from "@/lib/dates";
import { getDb } from "@/server/db/client";
import { hardDeleteReview } from "@/server/services/review-service";
import { referenceReviewIds, runStatisticsSnapshot } from "@/server/services/statistics-service";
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

describe("STAT-04 削除・編集の前後の差から、個別一覧に出ない GPA 帯・獲得成績を特定できない", () => {
  type Full = NonNullable<Stats> & { sensitiveHold?: boolean; gpaDifficultyCorrelation?: number | null };
  const twoBands = (i: number) => ({
    gpaBand: (i % 2 === 0 ? "FROM_3_0_TO_3_4" : "FROM_2_5_TO_2_9") as "FROM_3_0_TO_3_4" | "FROM_2_5_TO_2_9",
    perceivedDifficulty: i % 2 === 0 ? 2 : 4,
    qualityScore: 100,
  });

  async function setup(ip: string) {
    const a = await createOffering();
    await insertPublishedReviews(a.offering.id, 30, twoBands);
    await runStatisticsSnapshot();
    const c = await login(new TestClient(ip));
    const before = (await offeringStats(c, a.offering.id)) as Full;
    expect(before.segments.filter((s) => s.available).map((s) => s.segment).sort()).toEqual(["FROM_2_5_TO_2_9", "FROM_3_0_TO_3_4"]);
    return { a, c, before };
  }

  it("公開中のレビューを削除すると即時に除外し、次の定期更新まで GPA 帯別・成績分布・相関を出さない", async () => {
    const { a, c, before } = await setup("198.51.100.71");
    const victim = await getDb().review.findFirstOrThrow({ where: { offeringId: a.offering.id, gpaBand: "FROM_3_0_TO_3_4" } });
    await hardDeleteReview(victim.id, a.offering.id, a.course.id);
    const after = (await offeringStats(c, a.offering.id)) as Full;
    // 全体は引き続き表示（削除したレビューを除いて即時に再計算。下の構成員の確認を参照）
    expect(after.overall.available).toBe(true);
    expect(before.sensitiveHold).toBeUndefined();
    // GPA 帯別は全区分とも件数区間を含めて非表示 → どの区分が変わったか分からない
    expect(after.sensitiveHold).toBe(true);
    for (const s of after.segments) {
      expect(s.available).toBe(false);
      expect(s.reviewCountBand).toBe("非表示");
    }
    expect((after.overall.grades as { available: boolean }).available).toBe(false);
    expect(after.gpaDifficultyCorrelation ?? null).toBeNull();
    // 内部の参照データ（構成員）からも即時に除外
    expect(await referenceReviewIds(a.offering.id)).not.toContain(victim.id);
  });

  it("保留は変更が最小セル件数（5）たまった定期更新で解除される", async () => {
    const { a, c } = await setup("198.51.100.72");
    const victim = await getDb().review.findFirstOrThrow({ where: { offeringId: a.offering.id } });
    await hardDeleteReview(victim.id, a.offering.id, a.course.id);
    // 削除 1 + 追加 3 = 4 件：まだ解除しない（解除すると削除前との差が 4 件分の寄与になる）
    await insertPublishedReviews(a.offering.id, 3, twoBands);
    await runStatisticsSnapshot(addDays(new Date(), 7));
    expect(((await offeringStats(c, a.offering.id)) as Full).sensitiveHold).toBe(true);
    // さらに 1 件追加して 5 件：解除し、全件で再計算
    await insertPublishedReviews(a.offering.id, 1, twoBands);
    await runStatisticsSnapshot(addDays(new Date(), 14));
    const released = (await offeringStats(c, a.offering.id)) as Full;
    expect(released.sensitiveHold).toBeUndefined();
    expect(released.segments.filter((s) => s.available)).toHaveLength(2);
    expect((await referenceReviewIds(a.offering.id)).length).toBe(33);
  });

  it("公開中のレビューの編集も、次の定期更新で GPA 帯別を保留にする（編集 1 件の前後差を出さない）", async () => {
    const { a, c } = await setup("198.51.100.73");
    const edited = await getDb().review.findFirstOrThrow({ where: { offeringId: a.offering.id, gpaBand: "FROM_2_5_TO_2_9" } });
    await getDb().review.update({ where: { id: edited.id }, data: { perceivedDifficulty: 1, editVersion: { increment: 1 } } });
    await runStatisticsSnapshot(addDays(new Date(), 7));
    const after = (await offeringStats(c, a.offering.id)) as Full;
    expect(after.sensitiveHold).toBe(true);
    expect(after.segments.every((s) => !s.available)).toBe(true);
  });

  it("構成員でない（定期更新前の）レビューの削除では公開値を変えない", async () => {
    const { a, c, before } = await setup("198.51.100.74");
    await insertPublishedReviews(a.offering.id, 1, twoBands);
    const fresh = await getDb().review.findFirstOrThrow({
      where: { offeringId: a.offering.id, id: { notIn: await referenceReviewIds(a.offering.id) } },
    });
    await hardDeleteReview(fresh.id, a.offering.id, a.course.id);
    const after = (await offeringStats(c, a.offering.id)) as Full;
    expect(after).toEqual(before);
  });
});
