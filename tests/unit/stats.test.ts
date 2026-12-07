import { describe, expect, it } from "vitest";
import { effectiveSampleSize, iqrOutlier, jaccard, jensenShannon, largestRemainderPercent, mad, median, robustZ, shingles, spearman, weightedMean, weightedMedian } from "@/features/scoring/stats";

describe("統計関数", () => {
  it("中央値・重み付き中央値", () => {
    expect(median([3, 1, 2])).toBe(2);
    expect(median([1, 2, 3, 4])).toBe(2.5);
    expect(median([])).toBeNull();
    expect(weightedMedian([1, 2, 3], [1, 1, 10])).toBe(3);
  });
  it("MAD と robust z（MAD=0 は null）", () => {
    expect(mad([1, 1, 2, 2, 4, 6, 9])).toBe(1);
    expect(robustZ(5, [3, 3, 3, 3])).toBeNull();
    expect(Math.abs(robustZ(100, [1, 2, 3, 4, 5])!)).toBeGreaterThan(3.5);
  });
  it("IQR 判定（IQR=0 は判定しない）", () => {
    expect(iqrOutlier(10, [1, 1, 1, 1])).toBeNull();
    expect(iqrOutlier(100, [1, 2, 3, 4, 5, 6, 7, 8])).toBe(true);
  });
  it("有効サンプルサイズ", () => {
    expect(effectiveSampleSize([1, 1, 1, 1])).toBeCloseTo(4);
    expect(effectiveSampleSize([1, 0, 0, 0])).toBeCloseTo(1);
    expect(effectiveSampleSize([])).toBe(0);
  });
  it("重み付き平均", () => {
    expect(weightedMean([1, 5], [1, 3])).toBe(4);
    expect(weightedMean([1], [0])).toBeNull();
  });
  it("Jensen-Shannon は対称で 0〜1（底 2）", () => {
    const p = [0.5, 0.5, 0, 0, 0];
    const q = [0, 0, 0, 0.5, 0.5];
    expect(jensenShannon(p, p)).toBeCloseTo(0);
    expect(jensenShannon(p, q)).toBeCloseTo(jensenShannon(q, p));
    expect(jensenShannon(p, q)).toBeLessThanOrEqual(1 + 1e-9);
  });
  it("Spearman 相関", () => {
    expect(spearman([1, 2, 3, 4], [10, 20, 30, 40])).toBeCloseTo(1);
    expect(spearman([1, 2, 3, 4], [4, 3, 2, 1])).toBeCloseTo(-1);
    expect(spearman([1, 1, 1], [1, 2, 3])).toBeNull();
  });
  it("最大剰余法の丸めは合計 100", () => {
    for (const counts of [[1, 1, 1], [2.3, 4.1, 3.6], [7, 0, 0], [1, 2, 3, 4, 5]]) {
      expect(largestRemainderPercent(counts).reduce((a, b) => a + b, 0)).toBe(100);
    }
  });
  it("shingle の Jaccard", () => {
    expect(jaccard(shingles("abcdef"), shingles("abcdef"))).toBe(1);
    expect(jaccard(shingles("abcdef"), shingles("uvwxyz"))).toBe(0);
  });
});
