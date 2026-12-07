import type { ScoringConfig } from "../config";
import { jaccard, shingles } from "../stats";
import { buildResult, type DetectorResult, type FlagCandidate } from "../types";

export const DUPLICATE_DETECTOR_VERSION = "duplicate-1.0.0";

export interface DuplicateCorpus {
  /** normalizeForDuplicate 済みの同一開講クラスの既存自由記述 */
  sameOffering: string[];
  /** normalizeForDuplicate 済みの直近期間の他講義の自由記述（定型文の横断投稿検知用） */
  otherOfferingsRecent: string[];
}

/**
 * DuplicateTextDetector
 * - 正規化後 40 文字未満は対象外（短文・一般的な表現を重複扱いしない）
 * - 完全一致 → 重複候補、3-gram Jaccard ≥ 0.85 → 類似候補
 * - 類似度は審査用であり、本人の同一性を推定しない。投稿者プロファイルは生成しない
 */
export function detectDuplicate(normalizedCandidate: string | null, corpus: DuplicateCorpus, cfg: ScoringConfig): DetectorResult {
  const d = cfg.duplicate;
  const flags: FlagCandidate[] = [];
  if (!normalizedCandidate || Array.from(normalizedCandidate).length < d.minNormalizedLength) {
    return buildResult("DuplicateTextDetector", DUPLICATE_DETECTOR_VERSION, "duplicate", []);
  }
  const cand = shingles(normalizedCandidate, d.shingleSize);
  const check = (texts: string[], scope: "SAME_OFFERING" | "CROSS_OFFERING") => {
    let exact = false;
    let similar = false;
    for (const t of texts) {
      if (Array.from(t).length < d.minNormalizedLength) continue;
      if (t === normalizedCandidate) {
        exact = true;
        break;
      }
      if (!similar && jaccard(cand, shingles(t, d.shingleSize)) >= d.jaccardThreshold) similar = true;
    }
    // 同じ原因（同一テキスト）に由来するフラグは重複加算しない：完全一致があれば類似は計上しない
    if (exact) {
      flags.push({ flagType: "DUPLICATE_TEXT", severity: "MEDIUM", reasonCode: `EXACT_DUPLICATE_${scope}`, penalty: cfg.penalties.exactDuplicateText });
    } else if (similar) {
      flags.push({ flagType: "DUPLICATE_TEXT", severity: "LOW", reasonCode: `SIMILAR_TEXT_${scope}`, penalty: cfg.penalties.similarText });
    }
  };
  check(corpus.sameOffering, "SAME_OFFERING");
  check(corpus.otherOfferingsRecent, "CROSS_OFFERING");
  return buildResult("DuplicateTextDetector", DUPLICATE_DETECTOR_VERSION, "duplicate", flags);
}
