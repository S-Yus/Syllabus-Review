import { scoringConfig } from "@/features/scoring/config";

export const METADATA_QUALITY: Record<string, number> = { VERIFIED: 1.0, STALE: 0.5, UNVERIFIED: 0.3, CONFLICT: 0.0 };

export type CompletenessLabel = "RICH" | "SOME" | "LIMITED" | "PRIVACY_SUPPRESSED" | "NOT_AVAILABLE";

export const COMPLETENESS_LABEL_TEXT: Record<CompletenessLabel, string> = {
  RICH: "情報が比較的充実",
  SOME: "参考情報あり",
  LIMITED: "情報が限定的",
  PRIVACY_SUPPRESSED: "詳細非公開",
  NOT_AVAILABLE: "算出不可",
};

/**
 * 講義情報のデータ充実度（講義の優劣やレビューの正確性を保証するものではない）
 * completeness = 100 × (0.40N + 0.25Q + 0.20F + 0.15M)
 */
export function completenessScore(input: {
  reviewCount: number;
  effectiveSampleSize: number;
  meanQuality: number | null;
  meanFreshness: number | null;
  metadataQuality: number;
}): number | null {
  if (input.reviewCount === 0 || input.meanQuality === null || input.meanFreshness === null) return null;
  const c = scoringConfig.completeness;
  const N = Math.min(input.effectiveSampleSize / c.targetEffectiveSampleSize, 1);
  const w = c.weights;
  return 100 * (w.sample * N + w.quality * input.meanQuality + w.freshness * input.meanFreshness + w.metadata * input.metadataQuality);
}

export function completenessLabel(score: number | null, privacyOk: boolean): CompletenessLabel {
  if (score === null) return "NOT_AVAILABLE";
  if (!privacyOk) return "PRIVACY_SUPPRESSED";
  if (score >= 80) return "RICH";
  if (score >= 50) return "SOME";
  return "LIMITED";
}
