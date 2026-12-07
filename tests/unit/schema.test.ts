import { describe, expect, it } from "vitest";
import { createReviewSchema, hardContradictions, reviewFieldsSchema } from "@/features/reviews/schema";
import { countGraphemes, normalizeComment } from "@/features/reviews/text";
import { validFields } from "../helpers/fixtures";

const paths = (f: Parameters<typeof hardContradictions>[0]) => hardContradictions(f).map((i) => i.path);

describe("回答の明確な矛盾（422）", () => {
  it("矛盾のない回答は通る", () => expect(hardContradictions(validFields())).toEqual([]));
  it("出席確認なしなのに確認方法あり", () =>
    expect(paths(validFields({ attendanceFrequency: "NONE", attendanceMethods: ["LMS"] }))).toContain("attendanceMethods"));
  it("「なし」と他の方法の同時選択", () => expect(paths(validFields({ attendanceMethods: ["NONE", "LMS"] }))).toContain("attendanceMethods"));
  it("期末試験なしなのに持ち込み条件あり", () =>
    expect(paths(validFields({ finalExam: "NO", finalMaterialPolicy: "TEXTBOOK", examFormats: [] }))).toContain("finalMaterialPolicy"));
  it("試験ありなのに『試験なし』", () => expect(paths(validFields({ finalMaterialPolicy: "NO_EXAM" }))).toContain("finalMaterialPolicy"));
  it("配点合計が 100% 超", () =>
    expect(paths(validFields({ assessmentWeights: { FINAL_EXAM: 80, REPORT: 30 } }))).toContain("assessmentWeights"));
  it("正確な配点で合計が 100% でない", () =>
    expect(paths(validFields({ assessmentWeights: { FINAL_EXAM: 60, REPORT: 30 }, assessmentWeightsExact: true }))).toContain("assessmentWeights"));
  it("未選択の評価方法への配点", () => expect(paths(validFields({ assessmentWeights: { QUIZ: 20 } }))).toContain("assessmentWeights"));
  it("中止したのに S〜C", () => expect(paths(validFields({ enrollmentStatus: "WITHDREW", acquiredGrade: "A" }))).toContain("acquiredGrade"));
  it("成績未確定なのに確定成績", () => expect(paths(validFields({ gradingStatus: "NOT_YET", acquiredGrade: "B" }))).toContain("acquiredGrade"));
  it("確定済みなのに『未定』", () => expect(paths(validFields({ acquiredGrade: "PENDING" }))).toContain("acquiredGrade"));
});

describe("自由記述", () => {
  it("300 文字（書記素）まで許可", () => {
    expect(reviewFieldsSchema.safeParse(validFields({ comment: "あ".repeat(300) })).success).toBe(true);
    expect(reviewFieldsSchema.safeParse(validFields({ comment: "あ".repeat(301) })).success).toBe(false);
  });
  it("絵文字の結合文字列を 1 文字として数える", () => {
    expect(countGraphemes("👨‍👩‍👧‍👦")).toBe(1);
    expect(reviewFieldsSchema.safeParse(validFields({ comment: "😀".repeat(300) })).success).toBe(true);
    expect(reviewFieldsSchema.safeParse(validFields({ comment: "😀".repeat(301) })).success).toBe(false);
  });
  it("NFKC 正規化とゼロ幅文字の除去", () => {
    const r = normalizeComment("ＡＢＣ​テスト");
    expect(r.text).toBe("ABCテスト");
  });
  it("制御文字を拒否", () => {
    expect(reviewFieldsSchema.safeParse(validFields({ comment: "abc\u0007def" })).success).toBe(false);
  });
  it("空白のみは null 扱い", () => {
    const r = reviewFieldsSchema.safeParse(validFields({ comment: "   " }));
    expect(r.success && r.data.comment).toBe(null);
  });
});

describe("投稿リクエスト", () => {
  const base = {
    ...validFields(),
    offeringId: "8d0f6d7a-3a7e-4c7b-9a51-3f5d9a2e1c11",
    formId: "a".repeat(22),
    clientNonce: "b".repeat(43),
    confirmations: { attended: true, fromExperience: true, noPersonalInfo: true, noExamContent: true, agreeGuidelines: true },
  };
  it("確認事項がすべて true でなければ拒否", () => {
    expect(createReviewSchema.safeParse(base).success).toBe(true);
    expect(createReviewSchema.safeParse({ ...base, confirmations: { ...base.confirmations, noExamContent: false } }).success).toBe(false);
  });
  it("未知のフィールド（例: email）を拒否", () => {
    expect(createReviewSchema.safeParse({ ...base, email: "x@example.com" }).success).toBe(false);
  });
  it("一部の評価方法だけに配点を入力できる（回帰テスト：網羅的 record にしない）", () => {
    const r = createReviewSchema.safeParse({ ...base, assessmentWeights: { FINAL_EXAM: 60, REPORT: 40 }, assessmentWeightsExact: true });
    expect(r.success).toBe(true);
    expect(createReviewSchema.safeParse({ ...base, assessmentWeights: { BOGUS: 10 } }).success).toBe(false);
  });
  it("評価は 1〜5 の整数", () => {
    expect(createReviewSchema.safeParse({ ...base, perceivedDifficulty: 6 }).success).toBe(false);
    expect(createReviewSchema.safeParse({ ...base, perceivedDifficulty: 2.5 }).success).toBe(false);
  });
});
