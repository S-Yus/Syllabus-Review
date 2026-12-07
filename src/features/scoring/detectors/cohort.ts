import type { ScoringConfig } from "../config";
import { jensenShannon, toDistribution } from "../stats";
import { buildResult, type DetectorResult, type FlagCandidate } from "../types";

export const COHORT_DETECTOR_VERSION = "cohort-1.0.0";

/** 難易度 1〜5 の件数分布 */
export type RatingCounts = [number, number, number, number, number];

export interface CohortContext {
  /** 同一開講クラスの参照スナップショット（確定分布） */
  baselineOverall: RatingCounts;
  /** スナップショット後の新規投稿群（今回のレビューを含む） */
  recentOverall: RatingCounts;
  /** GPA 帯別（管理者向け情報フラグのみ。個別レビューの減点には使わない） */
  baselineByBand: Record<string, RatingCounts>;
  recentByBand: Record<string, RatingCounts>;
  candidateBand: string;
}

const sum = (c: readonly number[]) => c.reduce((a, b) => a + b, 0);

export function cohortShift(baseline: RatingCounts, recent: RatingCounts, cfg: ScoringConfig): number | null {
  if (sum(baseline) < cfg.cohort.minBaseline || sum(recent) < cfg.cohort.minRecent) return null;
  const p = toDistribution(baseline);
  const q = toDistribution(recent);
  if (!p || !q) return null;
  return jensenShannon(p, q);
}

/**
 * CohortShiftDetector
 * - GPA 帯は講義との相性を分析する変数であり、信頼性の指標ではない
 * - 個別レビューの減点に使うのは「開講クラス全体」の分布変化のみ。
 *   GPA 帯別の分布変化は INFO フラグ（減点 0）として管理者に提示する。
 *   → GPA 帯だけを変えても個別レビューの妥当性スコアは変化しない
 * - 分布変化だけでは減点しない。独立した行動異常がある場合にのみ PublicationPolicyEngine が減点する
 * - GPA 帯間の評価の逆転・相関の符号変化は判定に使用しない
 */
export function detectCohortShift(ctx: CohortContext, cfg: ScoringConfig): DetectorResult {
  const flags: FlagCandidate[] = [];
  const overall = cohortShift(ctx.baselineOverall, ctx.recentOverall, cfg);
  let penalty = 0;
  if (overall !== null && overall >= cfg.cohort.jsdThreshold) {
    flags.push({ flagType: "COHORT_DISTRIBUTION_SHIFT", severity: "LOW", reasonCode: "OFFERING_DISTRIBUTION_SHIFT", penalty: 0 });
    penalty = cfg.penalties.corroboratedCohortShift;
  }
  const bandBase = ctx.baselineByBand[ctx.candidateBand];
  const bandRecent = ctx.recentByBand[ctx.candidateBand];
  if (bandBase && bandRecent) {
    const band = cohortShift(bandBase, bandRecent, cfg);
    if (band !== null && band >= cfg.cohort.jsdThreshold) {
      flags.push({ flagType: "COHORT_DISTRIBUTION_SHIFT", severity: "INFO", reasonCode: "BAND_DISTRIBUTION_SHIFT_INFO", penalty: 0 });
    }
  }
  const result = buildResult("CohortShiftDetector", COHORT_DETECTOR_VERSION, "statistical", flags, { needsCorroboration: true });
  result.penalty = penalty;
  return result;
}
