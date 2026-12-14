import { describe, expect, it } from "vitest";
import {
  dirichletPosterior,
  huberMean,
  proportions,
  shrinkToPrior,
  shrunkTrimmedMean,
  totalVariation,
  trimmedMean,
  weightedMeanEstimate,
  weightedMedianEstimate,
  weightedQuantile,
  winsorizedMean,
} from "@/features/statistics/robust";

const ones = (n: number) => Array.from({ length: n }, () => 1);

describe("頑健な集計量", () => {
  it("重み付き分位点", () => {
    expect(weightedQuantile([1, 2, 3, 4, 5], ones(5), 0.5)).toBe(3);
    expect(weightedQuantile([1, 5], [3, 1], 0.5)).toBe(1);
    expect(weightedQuantile([], [], 0.5)).toBeNull();
  });

  it("トリム平均：α=0 は重み付き平均、等重みで両端を除く", () => {
    const xs = [1, 2, 3, 4, 100];
    expect(trimmedMean(xs, ones(5), 0).value).toBeCloseTo(weightedMeanEstimate(xs, ones(5)).value!);
    const t = trimmedMean(xs, ones(5), 0.2);
    expect(t.value).toBeCloseTo(3); // 1 と 100 を除き (2+3+4)/3
    expect(t.retained).toEqual([0, 1, 1, 1, 0]);
  });

  it("トリム平均：境界の要素は重みを按分する", () => {
    const t = trimmedMean([1, 2, 3, 4], ones(4), 0.1); // 下 0.4・上 0.4 を除く
    expect(t.retained![0]).toBeCloseTo(0.6);
    expect(t.retained![3]).toBeCloseTo(0.6);
    expect(t.value).toBeCloseTo(2.5);
    expect(() => trimmedMean([1], [1], 0.5)).toThrow(RangeError);
  });

  it("ウィンザー化平均は外れ値を分位点に切り詰める", () => {
    const xs = [1, 2, 3, 4, 5, 5, 5, 5, 5, 50];
    const w = winsorizedMean(xs, ones(10), 0.1);
    expect(w.value).toBeCloseTo((1 + 2 + 3 + 4 + 5 * 6) / 10);
    expect(w.retained![9]).toBeLessThan(0.1);
  });

  it("Huber：外れ値の影響を減らし、尺度 0 でも発散しない", () => {
    const h = huberMean([3, 3, 3, 3, 3, 3, 3, 3, 5, 5], ones(10));
    expect(h.value).toBeGreaterThan(3);
    expect(h.value).toBeLessThan(3.4); // 平均 3.4 より中心に寄る
    expect(huberMean([4, 4, 4], ones(3)).value).toBe(4);
    expect(huberMean([], []).value).toBeNull();
  });

  it("重み付き中央値は要素単位の影響を返さない", () => {
    expect(weightedMedianEstimate([1, 2, 9], ones(3))).toEqual({ value: 2, retained: null });
  });

  it("事前平均への縮小：件数が少ないほど事前平均に寄る", () => {
    const prior = { mean: 3, strength: 5 };
    expect(shrinkToPrior([5], [1], prior).value).toBeCloseTo((5 + 15) / 6);
    expect(shrinkToPrior(Array(100).fill(5), ones(100), prior).value).toBeGreaterThan(4.85);
    expect(shrunkTrimmedMean([1, 5, 5, 5, 5], ones(5), 0.2, prior).value).toBeCloseTo((3 * 5 + 15) / 8);
  });

  it("Dirichlet 事後平均・全変動距離", () => {
    const post = dirichletPosterior({ YES: 3 }, { YES: 0.5, NO: 0.5 }, 2);
    expect(post.YES).toBeCloseTo(4 / 5);
    expect(post.NO).toBeCloseTo(1 / 5);
    expect(proportions({ A: 1, B: 3 })).toEqual({ A: 0.25, B: 0.75 });
    expect(totalVariation({ A: 1 }, { B: 1 })).toBe(1);
    expect(totalVariation({ A: 0.5, B: 0.5 }, { A: 0.5, B: 0.5 })).toBe(0);
  });
});
