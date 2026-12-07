import type { ScoringConfig } from "../config";
import { buildResult, type DetectorResult, type FlagCandidate } from "../types";

export const BEHAVIOR_DETECTOR_VERSION = "behavior-1.0.0";

export interface BehaviorContext {
  /** サーバー計測の入力時間（秒）。計測不能・フォーム再発行時は null（UNKNOWN：異常とみなさない） */
  inputDurationSeconds: number | null;
  /** 同一セッションの直前投稿からの経過秒（なければ null） */
  secondsSinceLastSubmission: number | null;
  /** 同一開講クラスへの直近 1 時間の投稿数（今回を含む） */
  offeringSubmissionsLastHour: number;
}

/**
 * BehaviorAnomalyDetector
 * - 入力時間だけでは投稿拒否しない（アクセシビリティ機能・自動入力・再読み込みを考慮）
 * - 正確な入力時間や操作ログは永続保存しない（理由コードのみ）
 */
export function detectBehavior(ctx: BehaviorContext, cfg: ScoringConfig): DetectorResult {
  const b = cfg.behavior;
  const p = cfg.penalties;
  const flags: FlagCandidate[] = [];
  if (ctx.inputDurationSeconds !== null) {
    if (ctx.inputDurationSeconds < b.shortInputSeconds) {
      flags.push({ flagType: "SHORT_INPUT_DURATION", severity: "LOW", reasonCode: "INPUT_UNDER_5S", penalty: p.inputUnder5s });
    } else if (ctx.inputDurationSeconds < b.weakInputSeconds) {
      flags.push({ flagType: "SHORT_INPUT_DURATION", severity: "INFO", reasonCode: "INPUT_5_TO_15S", penalty: p.input5to15s });
    }
  }
  if (ctx.secondsSinceLastSubmission !== null && ctx.secondsSinceLastSubmission < b.rapidSubmissionSeconds) {
    flags.push({ flagType: "RAPID_SUBMISSION", severity: "LOW", reasonCode: "SESSION_RAPID_SUBMISSION", penalty: p.rapidSubmission });
  }
  if (ctx.offeringSubmissionsLastHour >= b.offeringBurstPerHour) {
    flags.push({ flagType: "COORDINATED_ABUSE", severity: "MEDIUM", reasonCode: "OFFERING_SUBMISSION_BURST", penalty: p.offeringBurst });
  }
  return buildResult("BehaviorAnomalyDetector", BEHAVIOR_DETECTOR_VERSION, "behavior", flags);
}
