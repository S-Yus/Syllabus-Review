import { describe, expect, it } from "vitest";
import { complementarySuppression, countBand, publicGradeDistribution } from "@/features/statistics/privacy";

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
