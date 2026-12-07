import { describe, expect, it } from "vitest";
import { freshnessWeight } from "@/features/scoring/freshness";

describe("時間減衰（半減期 2 年・講義終了日起点）", () => {
  const end = new Date("2024-07-31T00:00:00Z");
  it("終了直後は 1", () => expect(freshnessWeight(end, end)).toBeCloseTo(1));
  it("2 年後は 0.5", () => expect(freshnessWeight(end, new Date("2026-07-31T00:00:00Z"))).toBeCloseTo(0.5, 2));
  it("4 年後は 0.25", () => expect(freshnessWeight(end, new Date("2028-07-31T00:00:00Z"))).toBeCloseTo(0.25, 2));
  it("未来の終了日は 1 を超えない", () => expect(freshnessWeight(new Date("2030-01-01"), end)).toBeLessThanOrEqual(1));
});
