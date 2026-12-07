import { scoringConfig } from "./config";

export const FRESHNESS_VERSION = "freshness-1.0.0";

const MS_PER_YEAR = 365.2425 * 24 * 60 * 60 * 1000;

/**
 * FreshnessCalculator
 * freshness_weight = exp(-λ t), λ = ln2 / half_life
 * t は講義終了日からの経過年数（投稿日ではない）。開講中・未終了は t = 0。
 * 鮮度は集計重みにのみ使い、quality_score からは減点しない。
 */
export function freshnessWeight(endDate: Date, now: Date, halfLifeYears = scoringConfig.freshness.halfLifeYears): number {
  const t = Math.max(0, (now.getTime() - endDate.getTime()) / MS_PER_YEAR);
  const lambda = Math.LN2 / halfLifeYears;
  return Math.exp(-lambda * t);
}

export function yearsSince(endDate: Date, now: Date): number {
  return Math.max(0, (now.getTime() - endDate.getTime()) / MS_PER_YEAR);
}
