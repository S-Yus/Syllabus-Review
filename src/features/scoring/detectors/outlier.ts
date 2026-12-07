import type { ScoringConfig } from "../config";
import { effectiveSampleSize, iqrOutlier, robustZ } from "../stats";
import { buildResult, type DetectorResult, type FlagCandidate } from "../types";

export const OUTLIER_DETECTOR_VERSION = "outlier-1.0.0";

export interface ReferenceSample {
  /** 参照スナップショットに含まれる審査済み・公開済みレビュー（新規レビュー自身は含めない） */
  weights: number[];
  weeklyStudyMinutes: number[];
  assignmentMinutes: number[];
  difficulty: number[];
  workload: number[];
}

export interface OutlierCandidate {
  weeklyStudyMinutes: number | null;
  assignmentMinutes: number | null;
  difficulty: number | null;
  workload: number | null;
}

/**
 * StatisticalOutlierDetector
 * - 比較対象は同一開講クラスの参照スナップショットのみ
 * - 数値（時間区分の代表値）は中央値と MAD による robust z。MAD=0 なら IQR、IQR=0 なら判定しない
 * - 1〜5 の順序尺度は Z スコアを使わず、カテゴリ頻度（参照内の出現割合）で希少性を判定
 * - 単独では減点しない（needsCorroboration）。独立した異常証拠がある場合のみ最大 10 点
 */
export function detectOutlier(ref: ReferenceSample, cand: OutlierCandidate, cfg: ScoringConfig): DetectorResult {
  const o = cfg.outlier;
  const n = ref.weights.length;
  const nEff = effectiveSampleSize(ref.weights);
  const flags: FlagCandidate[] = [];
  if (n < o.minReferenceReviews || nEff < o.minEffectiveSampleSize) {
    return buildResult("StatisticalOutlierDetector", OUTLIER_DETECTOR_VERSION, "statistical", [], { needsCorroboration: true });
  }
  const numeric = (name: string, x: number | null, values: number[]) => {
    if (x === null || values.length < o.minReferenceReviews) return;
    const z = robustZ(x, values);
    if (z !== null) {
      if (Math.abs(z) > o.robustZThreshold) {
        flags.push({ flagType: "STATISTICAL_OUTLIER", severity: "INFO", reasonCode: `${name}_ROBUST_Z`, penalty: 0 });
      }
      return;
    }
    const iqr = iqrOutlier(x, values);
    if (iqr === true) flags.push({ flagType: "STATISTICAL_OUTLIER", severity: "INFO", reasonCode: `${name}_IQR`, penalty: 0 });
  };
  numeric("WEEKLY_STUDY", cand.weeklyStudyMinutes, ref.weeklyStudyMinutes);
  numeric("ASSIGNMENT_TIME", cand.assignmentMinutes, ref.assignmentMinutes);

  const ordinal = (name: string, x: number | null, values: number[]) => {
    if (x === null || values.length < o.minReferenceReviews) return;
    const share = values.filter((v) => v === x).length / values.length;
    if (share < o.rareCategoryShare) {
      flags.push({ flagType: "STATISTICAL_OUTLIER", severity: "INFO", reasonCode: `${name}_RARE_CATEGORY`, penalty: 0 });
    }
  };
  ordinal("DIFFICULTY", cand.difficulty, ref.difficulty);
  ordinal("WORKLOAD", cand.workload, ref.workload);

  // 減点は PublicationPolicyEngine が独立証拠の有無で決定する（カテゴリ合計で最大 10 点）
  const result = buildResult("StatisticalOutlierDetector", OUTLIER_DETECTOR_VERSION, "statistical", flags, {
    needsCorroboration: true,
  });
  if (result.triggered) result.penalty = cfg.penalties.corroboratedOutlier;
  return result;
}
