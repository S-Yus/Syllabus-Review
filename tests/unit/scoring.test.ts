import { describe, expect, it } from "vitest";
import { scoreReview, type ScoringContext } from "@/features/scoring";
import { scoringConfig } from "@/features/scoring/config";
import { detectContentSafety } from "@/features/scoring/detectors/content-safety";
import { decidePublication } from "@/features/scoring/policy";
import { normalizeForDuplicate } from "@/features/reviews/text";
import type { DetectorResult } from "@/features/scoring/types";
import { baseContext, validFields } from "../helpers/fixtures";

const scored = (fields = validFields(), ctx = baseContext()) => {
  const r = scoreReview(fields, ctx);
  if (r.kind !== "scored") throw new Error("blocked");
  return r.decision;
};

/** 参照データが十分にある文脈（難易度・負担はほぼ 3 に集中） */
function richReference(): ScoringContext["reference"] {
  const n = 40;
  return {
    weights: Array(n).fill(0.9),
    weeklyStudyMinutes: Array.from({ length: n }, (_, i) => (i % 2 ? 90 : 45)),
    assignmentMinutes: Array.from({ length: n }, (_, i) => (i % 3 ? 90 : 45)),
    difficulty: Array.from({ length: n }, (_, i) => (i < 30 ? 3 : 2)),
    workload: Array.from({ length: n }, (_, i) => (i < 30 ? 3 : 4)),
  };
}

describe("品質スコアと公開判定", () => {
  it("問題のない回答は 100 点で公開", () => {
    const d = scored();
    expect(d.qualityScore).toBe(100);
    expect(d.status).toBe("PUBLISHED");
    expect(d.reducedWeight).toBe(false);
  });

  it("自由記述は既定で承認制（PENDING）", () => {
    const d = scored(validFields({ comment: "毎週の課題で理解が深まった。" }));
    expect(d.status).toBe("PUBLISHED");
    expect(d.commentStatus).toBe("PENDING");
  });

  it("検証済み時間割と曜日が矛盾すると減点", () => {
    const d = scored(validFields({ claimedDay: "FRI", claimedPeriod: 5 }));
    expect(d.qualityScore).toBe(100 - scoringConfig.penalties.scheduleMismatch);
    expect(d.flags.map((f) => f.flagType)).toContain("METADATA_MISMATCH");
  });

  it("未検証の時間割との不一致は減点しない", () => {
    const ctx = baseContext({ offering: { ...baseContext().offering, metadataStatus: "UNVERIFIED" } });
    expect(scored(validFields({ claimedDay: "FRI" }), ctx).qualityScore).toBe(100);
  });

  it("公式の成績公開日より前の確定成績は保留（減点なし）", () => {
    const ctx = baseContext({ internal: { verifiedGradeReleaseDate: "2027-03-10", today: "2026-12-07" } });
    const d = scored(validFields(), ctx);
    expect(d.status).toBe("PENDING");
  });

  it("閾値：85 以上は通常重み、65〜84 は低重みで公開、65 未満は審査待ち", () => {
    const mk = (penalty: number): DetectorResult => ({
      detectorName: "T",
      detectorVersion: "t",
      category: "content",
      triggered: penalty > 0,
      severity: "LOW",
      penalty,
      reasonCodes: [],
      flags: [],
    });
    const at = (p: number) => decidePublication({ results: [mk(p)], hasComment: false, config: scoringConfig });
    expect(at(15)).toMatchObject({ qualityScore: 85, status: "PUBLISHED", reducedWeight: false });
    expect(at(16)).toMatchObject({ qualityScore: 84, status: "PUBLISHED", reducedWeight: true });
    expect(at(35)).toMatchObject({ qualityScore: 65, status: "PUBLISHED", reducedWeight: true });
    expect(at(36)).toMatchObject({ qualityScore: 64, status: "PENDING" });
  });

  it("カテゴリ別の減点上限を適用", () => {
    const d = scored(validFields({ claimedDay: "FRI", claimedCampus: "TOYOSU", observedFormat: "ON_DEMAND" }));
    expect(100 - d.qualityScore).toBeLessThanOrEqual(scoringConfig.maxPenalty.metadata);
  });
});

describe("統計的シグナルは単独では減点しない", () => {
  const rare = validFields({ perceivedDifficulty: 5, workloadRating: 5, weeklyStudyTime: "HOUR_6_PLUS" });

  it("外れ値のみ → 減点 0（INFO）", () => {
    const d = scored(rare, baseContext({ reference: richReference() }));
    expect(d.qualityScore).toBe(100);
    expect(d.flags.some((f) => f.flagType === "STATISTICAL_OUTLIER" && f.penalty === 0)).toBe(true);
  });

  it("外れ値 + 独立した行動異常 → 統計カテゴリ上限内で減点", () => {
    const ctx = baseContext({ reference: richReference(), behavior: { inputDurationSeconds: 3, secondsSinceLastSubmission: null, offeringSubmissionsLastHour: 0 } });
    const d = scored(rare, ctx);
    expect(d.penalties.statistical).toBeGreaterThan(0);
    expect(d.penalties.statistical).toBeLessThanOrEqual(scoringConfig.maxPenalty.statistical);
  });

  it("MAD=0 の参照データでも例外を出さない", () => {
    const ref = { weights: Array(30).fill(1), weeklyStudyMinutes: Array(30).fill(90), assignmentMinutes: Array(30).fill(90), difficulty: Array(30).fill(3), workload: Array(30).fill(3) };
    expect(() => scored(validFields({ weeklyStudyTime: "HOUR_6_PLUS" }), baseContext({ reference: ref }))).not.toThrow();
  });
});

describe("GPA 帯の不変性（高 GPA 優遇・低 GPA 減点をしない）", () => {
  const bands = ["BELOW_2_0", "FROM_2_0_TO_2_4", "FROM_2_5_TO_2_9", "FROM_3_0_TO_3_4", "FROM_3_5_TO_4_0", "NO_GPA", "UNDISCLOSED"] as const;

  it("GPA 帯だけを変えても品質スコア・公開判定は同一", () => {
    const outcomes = bands.map((b) => {
      const d = scored(validFields({ gpaBand: b }), baseContext({ reference: richReference() }));
      return [d.qualityScore, d.status, d.reducedWeight];
    });
    expect(new Set(outcomes.map((o) => JSON.stringify(o))).size).toBe(1);
  });

  it("GPA 帯別の分布変化があっても減点しない（INFO のみ）", () => {
    const shifted: [number, number, number, number, number] = [0, 0, 0, 2, 30];
    const base: [number, number, number, number, number] = [0, 2, 30, 2, 0];
    const results = bands.map((b) => {
      const ctx = baseContext({
        cohort: { baselineOverall: [0, 5, 60, 5, 0], recentOverall: [0, 5, 60, 6, 0], baselineByBand: { [b]: base }, recentByBand: { [b]: shifted } },
      });
      return scored(validFields({ gpaBand: b, perceivedDifficulty: 5 }), ctx);
    });
    for (const d of results) {
      expect(d.qualityScore).toBe(100);
      expect(d.flags.find((f) => f.reasonCode === "BAND_DISTRIBUTION_SHIFT_INFO")?.penalty ?? 0).toBe(0);
    }
  });
});

describe("自由記述の安全性", () => {
  it.each([
    ["連絡は someone@example.com まで", "EMAIL_ADDRESS"],
    ["詳しくは https://example.com を参照", "URL"],
    ["090-1234-5678 に電話", "PHONE_NUMBER"],
    ["<script>alert(1)</script>", "HTML_MARKUP"],
  ])("%s → 投稿拒否（%s）", (text, reason) => {
    expect(detectContentSafety(text, scoringConfig).blocking).toContain(reason);
    expect(scoreReview(validFields({ comment: text }), baseContext()).kind).toBe("blocked");
  });

  it("問題のない文章は拒否しない", () => {
    expect(detectContentSafety("毎週レポートがあり、締切は厳しめ。", scoringConfig).blocking).toEqual([]);
  });
});

describe("重複テキスト", () => {
  it("同一講義の完全一致コメントは減点", () => {
    const text = "毎週の課題が多めで、締め切りが厳しいので早めに取りかかる必要があった。授業中の小テストも毎回あるので復習が欠かせない。";
    const ctx = baseContext({ duplicates: { sameOffering: [normalizeForDuplicate(text)], otherOfferingsRecent: [] } });
    const d = scored(validFields({ comment: text }), ctx);
    expect(d.penalties.duplicate).toBeGreaterThan(0);
  });
});
