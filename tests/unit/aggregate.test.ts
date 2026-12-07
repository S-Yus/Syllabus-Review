import { describe, expect, it } from "vitest";
import { aggregate, weightOf, type StatReview } from "@/features/statistics/aggregate";
import { completenessLabel, completenessScore } from "@/features/statistics/completeness";
import { gradeToBucket } from "@/features/reviews/labels";

function review(i: number, o: Partial<StatReview> = {}): StatReview {
  return {
    id: `r${i}`,
    qualityScore: 100,
    freshness: 1,
    gpaBand: "FROM_3_0_TO_3_4",
    acquiredGrade: "A",
    perceivedDifficulty: 3,
    workloadRating: 3,
    evaluationClarity: 4,
    weeklyStudyTime: "HOUR_1_2",
    assignmentFrequency: "WEEKLY",
    observedFormat: "IN_PERSON",
    attendanceFrequency: "MOST_CLASSES",
    attendanceRequired: "REQUIRED",
    attendanceMethods: ["LMS"],
    assessmentMethods: ["FINAL_EXAM"],
    midtermExam: "NO",
    finalExam: "YES",
    examFormats: ["WRITTEN"],
    midtermMaterialPolicy: "NO_EXAM",
    finalMaterialPolicy: "NOT_ALLOWED",
    groupWorkFrequency: "RARELY",
    ...o,
  };
}

describe("重み付き集計", () => {
  it("重みは q × f（GPA 帯を含まない）", () => {
    expect(weightOf({ qualityScore: 80, freshness: 0.5 })).toBeCloseTo(0.4);
  });

  it("GPA 帯を入れ替えても全体集計は変わらない", () => {
    const rs = Array.from({ length: 20 }, (_, i) => review(i, { perceivedDifficulty: (i % 5) + 1, gpaBand: i % 2 ? "BELOW_2_0" : "FROM_3_5_TO_4_0" }));
    const swapped = rs.map((r) => ({ ...r, gpaBand: r.gpaBand === "BELOW_2_0" ? "FROM_3_5_TO_4_0" : "BELOW_2_0" }));
    const a = aggregate(rs);
    const b = aggregate(swapped);
    expect(a.difficulty).toEqual(b.difficulty);
    expect(a.grades).toEqual(b.grades);
  });

  it("未定・単位認定・該当なしは成績分布の分母から除外", () => {
    const rs = [review(1, { acquiredGrade: "S" }), review(2, { acquiredGrade: "PENDING" }), review(3, { acquiredGrade: "CREDIT_RECOGNIZED" }), review(4, { acquiredGrade: "F" })];
    const g = aggregate(rs).grades;
    expect(g.n).toBe(2);
    expect(g.raw.S).toBe(1);
    expect(g.raw.FAIL).toBe(1);
    expect(gradeToBucket("NOT_APPLICABLE")).toBeNull();
    expect(gradeToBucket("D")).toBe("FAIL");
  });

  it("低品質・古いレビューほど重みが小さい", () => {
    const a = aggregate([review(1, { perceivedDifficulty: 5, qualityScore: 100, freshness: 1 }), review(2, { perceivedDifficulty: 1, qualityScore: 65, freshness: 0.25 })]);
    expect(a.difficulty.weightedMean!).toBeGreaterThan(4);
  });

  it("UNKNOWN 回答は事実分布から除外", () => {
    const a = aggregate([review(1, { attendanceFrequency: "UNKNOWN" }), review(2)]);
    expect(a.facts.attendanceFrequency!.n).toBe(1);
  });
});

describe("データ充実度", () => {
  it("式どおりに計算し 0〜100 に収まる", () => {
    const s = completenessScore({ reviewCount: 40, effectiveSampleSize: 30, meanQuality: 1, meanFreshness: 1, metadataQuality: 1 })!;
    expect(s).toBeCloseTo(100);
    const low = completenessScore({ reviewCount: 3, effectiveSampleSize: 3, meanQuality: 0.7, meanFreshness: 0.5, metadataQuality: 0.3 })!;
    expect(low).toBeCloseTo(100 * (0.4 * 0.1 + 0.25 * 0.7 + 0.2 * 0.5 + 0.15 * 0.3));
    expect(completenessScore({ reviewCount: 0, effectiveSampleSize: 0, meanQuality: null, meanFreshness: null, metadataQuality: 1 })).toBeNull();
  });
  it("プライバシー基準未達はスコアに関係なく秘匿ラベル", () => {
    expect(completenessLabel(95, false)).toBe("PRIVACY_SUPPRESSED");
    expect(completenessLabel(80, true)).toBe("RICH");
    expect(completenessLabel(50, true)).toBe("SOME");
    expect(completenessLabel(10, true)).toBe("LIMITED");
  });
});
