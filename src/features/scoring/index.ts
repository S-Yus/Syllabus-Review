import type { ReviewFields } from "@/features/reviews/schema";
import { TIME_BAND_MINUTES } from "@/features/reviews/labels";
import { normalizeForDuplicate } from "@/features/reviews/text";
import { scoringConfig, SCORING_VERSION, type ScoringConfig } from "./config";
import { detectBehavior, type BehaviorContext } from "./detectors/behavior";
import { detectCohortShift, type CohortContext } from "./detectors/cohort";
import { detectContentSafety, type BlockingReason } from "./detectors/content-safety";
import { detectDuplicate, type DuplicateCorpus } from "./detectors/duplicate";
import { detectInternal, type InternalContext } from "./detectors/internal";
import { detectMetadata, type OfferingMetadataContext } from "./detectors/metadata";
import { detectOutlier, type ReferenceSample } from "./detectors/outlier";
import { decidePublication, type PolicyDecision } from "./policy";
import type { DetectorResult } from "./types";

export { SCORING_VERSION };

export interface ScoringContext {
  offering: OfferingMetadataContext;
  internal: InternalContext;
  reference: ReferenceSample;
  cohort: Omit<CohortContext, "candidateBand">;
  behavior: BehaviorContext;
  duplicates: DuplicateCorpus;
}

export type ScoringOutcome =
  | { kind: "blocked"; reasons: BlockingReason[] }
  | { kind: "scored"; decision: PolicyDecision; results: DetectorResult[]; scoringVersion: string };

export function minutesOf(band: string): number | null {
  return TIME_BAND_MINUTES[band]?.representative ?? null;
}

/**
 * 多層的妥当性判定のオーケストレーション（純粋関数・決定的）。
 * 乱数・現在時刻に依存しない（時刻は context.internal.today として注入する）。
 * GPA 帯は CohortShiftDetector の INFO フラグのグルーピングにのみ使い、減点・重みには使わない。
 */
export function scoreReview(fields: ReviewFields, ctx: ScoringContext, cfg: ScoringConfig = scoringConfig): ScoringOutcome {
  const content = detectContentSafety(fields.comment, cfg);
  if (content.blocking.length > 0) return { kind: "blocked", reasons: content.blocking };

  const results: DetectorResult[] = [
    detectMetadata(
      ctx.offering,
      {
        claimedDay: fields.claimedDay,
        claimedPeriod: fields.claimedPeriod,
        claimedCampus: fields.claimedCampus,
        observedFormat: fields.observedFormat,
      },
      cfg,
    ),
    detectInternal(fields, ctx.internal, cfg),
    detectOutlier(
      ctx.reference,
      {
        weeklyStudyMinutes: minutesOf(fields.weeklyStudyTime),
        assignmentMinutes: minutesOf(fields.assignmentTime),
        difficulty: fields.perceivedDifficulty,
        workload: fields.workloadRating,
      },
      cfg,
    ),
    detectCohortShift({ ...ctx.cohort, candidateBand: fields.gpaBand }, cfg),
    detectBehavior(ctx.behavior, cfg),
    detectDuplicate(fields.comment ? normalizeForDuplicate(fields.comment) : null, ctx.duplicates, cfg),
    content.result,
  ];
  const decision = decidePublication({ results, hasComment: fields.comment !== null, config: cfg });
  return { kind: "scored", decision, results, scoringVersion: SCORING_VERSION };
}
