import type { CommentStatus, ReviewStatus } from "@/generated/prisma/enums";
import type { ScoringConfig } from "./config";
import { clamp } from "./stats";
import type { DetectorResult, FlagCandidate, PenaltyCategory, PolicyOverride } from "./types";

export const POLICY_VERSION = "policy-1.0.0";

export interface PolicyInput {
  results: DetectorResult[];
  hasComment: boolean;
  config: ScoringConfig;
}

export interface PolicyDecision {
  qualityScore: number;
  status: ReviewStatus;
  commentStatus: CommentStatus | null;
  /** 集計重みの低下対象（65〜84） */
  reducedWeight: boolean;
  penalties: Record<PenaltyCategory, number>;
  flags: (FlagCandidate & { detectorVersion: string })[];
  reasons: string[];
}

/**
 * PublicationPolicyEngine
 * Q = clamp(100 - ΣP_category, 0, 100)。カテゴリごとに上限を適用。
 * 統計的シグナル（外れ値・分布変化）は独立した異常証拠（行動異常・重複テキスト）がある場合のみ減点。
 * スコアは「真実である確率」ではなく運用上のヒューリスティック指標。
 */
export function decidePublication(input: PolicyInput): PolicyDecision {
  const { config: cfg } = input;
  const penalties: Record<PenaltyCategory, number> = {
    metadata: 0,
    consistency: 0,
    behavior: 0,
    duplicate: 0,
    statistical: 0,
    content: 0,
  };
  const independentEvidence = input.results.some(
    (r) => (r.category === "behavior" && r.penalty > 0) || (r.category === "duplicate" && r.triggered),
  );

  const overrides = new Set<PolicyOverride>();
  const flags: PolicyDecision["flags"] = [];
  for (const r of input.results) {
    for (const o of r.overrides ?? []) overrides.add(o);
    let applied = r.penalty;
    if (r.needsCorroboration && !independentEvidence) applied = 0;
    if (r.category && applied > 0) penalties[r.category] += applied;
    for (const f of r.flags) {
      const effective = r.needsCorroboration ? (independentEvidence && applied > 0 ? f.penalty || 0 : 0) : f.penalty;
      flags.push({ ...f, penalty: effective, detectorVersion: r.detectorVersion });
    }
  }
  // 統計カテゴリの減点はフラグ単位ではなくカテゴリで付与されるため、代表フラグに記録する
  if (penalties.statistical > 0) {
    const rep = flags.find((f) => f.flagType === "STATISTICAL_OUTLIER" || f.flagType === "COHORT_DISTRIBUTION_SHIFT");
    if (rep) rep.penalty = Math.min(penalties.statistical, cfg.maxPenalty.statistical);
  }

  let total = 0;
  for (const cat of Object.keys(penalties) as PenaltyCategory[]) {
    penalties[cat] = Math.min(penalties[cat], cfg.maxPenalty[cat]);
    total += penalties[cat];
  }
  const qualityScore = Math.round(clamp(100 - total, 0, 100));

  // 協調的な荒らしの疑い：分布変化 + 独立した行動異常 → レビュー全体を保留
  const coordinated = independentEvidence && input.results.some((r) => r.detectorName === "CohortShiftDetector" && r.penalty > 0 && r.flags.some((f) => f.reasonCode === "OFFERING_DISTRIBUTION_SHIFT"));
  if (coordinated) overrides.add("HOLD_REVIEW");
  if (flags.some((f) => f.flagType === "HARASSMENT" && (f.severity === "HIGH" || f.severity === "CRITICAL"))) {
    overrides.add("HOLD_COMMENT");
  }

  let status: ReviewStatus = qualityScore >= cfg.publication.publishMin ? "PUBLISHED" : "PENDING";
  const reasons: string[] = [];
  if (qualityScore < cfg.publication.publishMin) reasons.push("LOW_QUALITY_SCORE");
  if (overrides.has("HOLD_REVIEW")) {
    status = "PENDING";
    reasons.push("HELD_FOR_REVIEW");
  }
  if (overrides.has("REJECT")) status = "REJECTED";

  let commentStatus: CommentStatus | null = null;
  if (input.hasComment) {
    commentStatus = cfg.comments.requireApproval || overrides.has("HOLD_COMMENT") ? "PENDING" : "APPROVED";
    if (overrides.has("HOLD_COMMENT")) reasons.push("COMMENT_NEEDS_REVIEW");
  }

  return {
    qualityScore,
    status,
    commentStatus,
    reducedWeight: qualityScore < cfg.publication.autoPublishMin,
    penalties,
    flags,
    reasons,
  };
}
