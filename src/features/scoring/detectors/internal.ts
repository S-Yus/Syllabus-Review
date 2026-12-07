import type { ReviewFields } from "@/features/reviews/schema";
import { FINAL_GRADES } from "@/features/reviews/schema";
import type { ScoringConfig } from "../config";
import { buildResult, type DetectorResult, type FlagCandidate } from "../types";

export const INTERNAL_DETECTOR_VERSION = "internal-1.0.0";

export interface InternalContext {
  /** 確認済みの成績公開日（JST 日付 YYYY-MM-DD）。未確認・不明は null */
  verifiedGradeReleaseDate: string | null;
  today: string; // YYYY-MM-DD (JST)
}

/**
 * InternalConsistencyDetector（修正可能な軽度の矛盾のみ。明確な矛盾はスキーマで 422 拒否済み）
 */
export function detectInternal(f: ReviewFields, ctx: InternalContext, cfg: ScoringConfig): DetectorResult {
  const flags: FlagCandidate[] = [];
  const soft = (reasonCode: string) =>
    flags.push({ flagType: "INTERNAL_CONTRADICTION", severity: "LOW", reasonCode, penalty: cfg.penalties.softContradiction });
  const am = new Set(f.assessmentMethods);

  if (f.assignmentFrequency === "NONE" && am.has("ASSIGNMENT")) soft("ASSIGNMENT_NONE_BUT_GRADED");
  if (f.midtermExam === "NO" && am.has("MIDTERM_EXAM")) soft("MIDTERM_NO_BUT_GRADED");
  if (f.finalExam === "NO" && am.has("FINAL_EXAM")) soft("FINAL_NO_BUT_GRADED");
  if (f.reportCount === 0 && am.has("REPORT")) soft("REPORT_ZERO_BUT_GRADED");
  if (f.presentationCount === 0 && am.has("PRESENTATION")) soft("PRESENTATION_ZERO_BUT_GRADED");
  if (f.groupWorkFrequency === "NONE" && am.has("GROUP_WORK")) soft("GROUPWORK_NONE_BUT_GRADED");
  if (f.weeklyStudyTime === "HOUR_6_PLUS" && f.workloadRating === 1) soft("HEAVY_STUDY_BUT_VERY_LIGHT");
  if (f.weeklyStudyTime === "MIN_0_30" && f.assignmentFrequency === "NONE" && f.workloadRating === 5) {
    soft("LIGHT_STUDY_BUT_VERY_HEAVY");
  }

  const overrides: ("HOLD_REVIEW")[] = [];
  if (ctx.verifiedGradeReleaseDate && ctx.today < ctx.verifiedGradeReleaseDate && FINAL_GRADES.has(f.acquiredGrade)) {
    // 早期通知等の例外があり得るため虚偽とは断定せず、減点なしで保留のみ
    flags.push({ flagType: "INTERNAL_CONTRADICTION", severity: "MEDIUM", reasonCode: "GRADE_BEFORE_RELEASE", penalty: 0 });
    overrides.push("HOLD_REVIEW");
  }
  return buildResult("InternalConsistencyDetector", INTERNAL_DETECTOR_VERSION, "consistency", flags, { overrides });
}
