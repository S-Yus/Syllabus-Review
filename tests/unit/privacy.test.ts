import { describe, expect, it } from "vitest";
import { largestRemainderPercent } from "@/features/scoring/stats";
import {
  complementarySuppression,
  countBand,
  PUBLIC_PERCENT_STEP,
  publicGradeDistribution,
  roundedPercent,
  samplingUncertaintyHint,
} from "@/features/statistics/privacy";

const t = { minGroup: 10, minCell: 5 };
const grades = (S: number, A: number, B: number, C: number, FAIL: number) => ({ S, A, B, C, FAIL });

describe("件数の区間表示", () => {
  it.each([
    [3, "10件未満"],
    [10, "10〜19件"],
    [19, "10〜19件"],
    [20, "20〜49件"],
    [99, "50〜99件"],
    [100, "100件以上"],
  ])("%i → %s", (n, label) => expect(countBand(n, 10)).toBe(label));
});

describe("補完的抑制", () => {
  it("差し引きで少数グループが逆算できる場合は追加で非表示", () => {
    // 合計 33 = 15 + 12 + 6。6 のグループだけ隠すと 33-15-12=6 で逆算できる
    const visible = complementarySuppression(33, [{ key: "a", count: 15 }, { key: "b", count: 12 }, { key: "c", count: 6 }], 10);
    expect(visible.has("c")).toBe(false);
    expect(visible.size).toBe(1);
    expect(visible.has("a")).toBe(true);
  });
  it("非表示グループがなければそのまま", () => {
    expect(complementarySuppression(30, [{ key: "a", count: 15 }, { key: "b", count: 15 }], 10).size).toBe(2);
  });
  it("残余が minGroup 以上なら追加抑制しない", () => {
    expect(complementarySuppression(40, [{ key: "a", count: 15 }, { key: "b", count: 12 }, { key: "c", count: 6 }, { key: "d", count: 7 }], 10).size).toBe(2);
  });
});

describe("成績分布の公開", () => {
  it("有効回答 10 件未満は非表示", () => {
    expect(publicGradeDistribution(grades(5, 4, 0, 0, 0), grades(5, 4, 0, 0, 0), 9, t)).toEqual({ available: false, reason: "INSUFFICIENT_DATA" });
  });
  it("全カテゴリ 5 件以上なら詳細区分", () => {
    const r = publicGradeDistribution(grades(5, 6, 7, 5, 5), grades(5, 6, 7, 5, 5), 28, t);
    expect(r.available && r.mergeLevel).toBe(0);
    expect(r.available && r.buckets.reduce((s, b) => s + b.percent, 0)).toBe(100);
  });
  it("少数セルがあれば統合区分（非表示セルを作らない）", () => {
    const r = publicGradeDistribution(grades(3, 4, 6, 2, 5), grades(3, 4, 6, 2, 5), 20, t);
    expect(r.available && r.mergeLevel).toBe(1);
  });
  it("全員同一成績は同質性による推定を防ぐため詳細を出さない", () => {
    const r = publicGradeDistribution(grades(12, 0, 0, 0, 0), grades(12, 0, 0, 0, 0), 12, t);
    expect(r.available && r.mergeLevel).toBe(2);
    expect(r.available && r.buckets.map((b) => b.key)).toEqual(["PASS", "FAIL"]);
  });
  it("全員不可は非表示", () => {
    expect(publicGradeDistribution(grades(0, 0, 0, 0, 12), grades(0, 0, 0, 0, 12), 12, t)).toEqual({ available: false, reason: "PRIVACY" });
  });
  it("不可が 1〜4 件なら合格/不可でも非表示", () => {
    expect(publicGradeDistribution(grades(4, 4, 4, 4, 2), grades(4, 4, 4, 4, 2), 18, t).available).toBe(false);
  });
});

describe("割合の刻み（Phase 2E）", () => {
  it("公開既定は 10% 刻み", () => expect(PUBLIC_PERCENT_STEP).toBe(10));
  it("合計は常に 100 で、すべて step の倍数", () => {
    for (const counts of [[1, 2, 3, 4, 5], [7, 0, 0, 0, 1], [3, 3, 3], [1, 1, 1, 1, 1, 1, 1], [19, 1]]) {
      const r = roundedPercent(counts, 10);
      expect(r.reduce((a, b) => a + b, 0)).toBe(100);
      expect(r.every((x) => x % 10 === 0)).toBe(true);
    }
  });
  it("step=1 は従来の最大剰余法と一致", () => {
    for (const counts of [[1, 2, 3, 4, 5], [7, 0, 0, 0, 1], [3, 3, 3], [2.5, 1.25, 0.75]]) {
      expect(roundedPercent(counts, 1)).toEqual(largestRemainderPercent(counts));
    }
  });
  it("1 件の差が 10% 刻みでは見えないことがある（10〜19 件の区間）", () => {
    // 1% 刻みでは 12 件は [92, 8]、13 件も [92, 8] だが、他の区分や平均と組み合わせると件数が絞れる。
    // 10% 刻みでは 12 件と 13 件のどちらも [90, 10] で区別できない
    expect(roundedPercent([11, 1], 10)).toEqual(roundedPercent([12, 1], 10));
  });
  it("全件 0 は 0、step が 100 を割り切らなければ例外", () => {
    expect(roundedPercent([0, 0], 10)).toEqual([0, 0]);
    expect(() => roundedPercent([1, 2], 7)).toThrow(RangeError);
    expect(() => roundedPercent([1, 2], 0)).toThrow(RangeError);
  });
  it("成績分布の公開値も 10% 刻み", () => {
    const r = publicGradeDistribution(grades(5, 6, 7, 5, 5), grades(5, 6, 7, 5, 5), 28, t);
    expect(r.available && r.buckets.every((b) => b.percent % 10 === 0)).toBe(true);
  });
});

describe("ばらつきの目安（件数区間のみから決まる）", () => {
  it("区間ごとに固定の文言で、件数そのものは含まない", () => {
    expect(samplingUncertaintyHint(countBand(5, 10))).toBeNull();
    const hints = [10, 15, 19].map((n) => samplingUncertaintyHint(countBand(n, 10)));
    expect(new Set(hints).size).toBe(1); // 区間内の件数で変わらない
    for (const n of [10, 20, 50, 100, 400]) expect(samplingUncertaintyHint(countBand(n, 10))).not.toMatch(new RegExp(`${n}件`));
    expect(samplingUncertaintyHint("20〜49件")).toContain("±0.4");
    expect(samplingUncertaintyHint("100件以上")).toContain("±0.2");
  });
});
