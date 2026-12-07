import { describe, expect, it } from "vitest";
import * as statsRoute from "@/app/api/offerings/[id]/statistics/route";
import { getDb } from "@/server/db/client";
import { runStatisticsSnapshot } from "@/server/services/statistics-service";
import { createOffering, insertPublishedReviews, login } from "../helpers/flows";

type Seg = { segment: string; available: boolean; reviewCountBand: string; grades: { available: boolean; mergeLevel?: number } };
type Payload = { statistics: { overall: Seg; segments: Seg[]; completeness: { label: string } } | null };

describe("公開統計のプライバシー", () => {
  it("10 件未満の講義は統計を表示しない", async () => {
    const { offering } = await createOffering();
    await insertPublishedReviews(offering.id, 9);
    await runStatisticsSnapshot();
    const c = await login();
    const r = await c.call<Payload>(statsRoute.GET, { params: { id: offering.id } });
    expect(r.json.statistics?.overall.available ?? false).toBe(false);
  });

  it("少数の GPA 帯は非表示、差し引きで逆算できる帯も補完的に非表示", async () => {
    const { offering } = await createOffering();
    const plan = [
      ...Array(15).fill("FROM_3_0_TO_3_4"),
      ...Array(12).fill("FROM_2_5_TO_2_9"),
      ...Array(6).fill("BELOW_2_0"), // 少数グループ（非表示）
    ];
    await insertPublishedReviews(offering.id, plan.length, (i) => ({ gpaBand: plan[i], acquiredGrade: (["S", "A", "B", "C", "F"] as const)[i % 5] }));
    await runStatisticsSnapshot();
    const c = await login();
    const r = await c.call<Payload>(statsRoute.GET, { params: { id: offering.id } });
    const s = r.json.statistics!;
    expect(s.overall.available).toBe(true);
    expect(s.overall.reviewCountBand).toBe("20〜49件");
    const vis = Object.fromEntries(s.segments.map((x) => [x.segment, x.available]));
    expect(vis.BELOW_2_0).toBe(false);
    // 33 - 15 - 12 = 6 となり逆算できるため、最小の表示グループ（12 件）も非表示
    expect(vis.FROM_2_5_TO_2_9).toBe(false);
    expect(vis.FROM_3_0_TO_3_4).toBe(true);
  });

  it("公開 DTO に正確な件数・レビュー ID を含めない", async () => {
    const { offering } = await createOffering();
    await insertPublishedReviews(offering.id, 23);
    await runStatisticsSnapshot();
    const pub = await getDb().courseStatistic.findUniqueOrThrow({ where: { statKey: `OFFERING:${offering.id}:ALL:PUBLIC` } });
    const text = JSON.stringify(pub.payload);
    const ids = (await getDb().review.findMany({ select: { id: true } })).map((x) => x.id);
    for (const id of ids) expect(text).not.toContain(id);
    expect(text).not.toMatch(/"reviewCount"\s*:\s*23\b/);
    expect(text).not.toMatch(/"rawCounts"|"raw"\s*:/);
  });

  it("全員が同じ成績の講義は細かい成績分布を出さない", async () => {
    const { offering } = await createOffering();
    await insertPublishedReviews(offering.id, 14, () => ({ acquiredGrade: "S" }));
    await runStatisticsSnapshot();
    const c = await login();
    const r = await c.call<Payload>(statsRoute.GET, { params: { id: offering.id } });
    const g = r.json.statistics!.overall.grades;
    expect(!g.available || g.mergeLevel === 2).toBe(true);
  });

  it("新規投稿は週次スナップショットまで公開統計に反映しない", async () => {
    const { offering } = await createOffering();
    await insertPublishedReviews(offering.id, 12);
    await runStatisticsSnapshot();
    const before = JSON.stringify((await getDb().courseStatistic.findUniqueOrThrow({ where: { statKey: `OFFERING:${offering.id}:ALL:PUBLIC` } })).payload);
    await insertPublishedReviews(offering.id, 30, () => ({ perceivedDifficulty: 5 }));
    const after = JSON.stringify((await getDb().courseStatistic.findUniqueOrThrow({ where: { statKey: `OFFERING:${offering.id}:ALL:PUBLIC` } })).payload);
    expect(after).toBe(before);
  });
});
