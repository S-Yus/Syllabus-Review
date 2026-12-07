import type { FlagType, Severity } from "@/generated/prisma/enums";

export type PenaltyCategory = "metadata" | "consistency" | "behavior" | "duplicate" | "statistical" | "content";

export interface FlagCandidate {
  flagType: FlagType;
  severity: Severity;
  reasonCode: string;
  penalty: number;
}

/** 各検知器の共通出力 */
export interface DetectorResult {
  detectorName: string;
  detectorVersion: string;
  category: PenaltyCategory | null;
  triggered: boolean;
  severity: Severity;
  penalty: number;
  reasonCodes: string[];
  flags: FlagCandidate[];
  /** 統計的シグナル：独立した異常証拠がある場合のみ減点する */
  needsCorroboration?: boolean;
  /** 公開判定の上書き（スコアより優先） */
  overrides?: PolicyOverride[];
}

export type PolicyOverride =
  | "HOLD_REVIEW" // レビュー全体を保留
  | "HOLD_COMMENT" // 自由記述のみ保留
  | "REJECT"; // 投稿拒否

export const SEVERITY_ORDER: Record<Severity, number> = { INFO: 0, LOW: 1, MEDIUM: 2, HIGH: 3, CRITICAL: 4 };

export function maxSeverity(flags: readonly { severity: Severity }[]): Severity {
  let best: Severity = "INFO";
  for (const f of flags) if (SEVERITY_ORDER[f.severity] > SEVERITY_ORDER[best]) best = f.severity;
  return best;
}

/** フラグ配列から DetectorResult を組み立てる（同一理由コードは 1 回のみ計上） */
export function buildResult(
  detectorName: string,
  detectorVersion: string,
  category: PenaltyCategory | null,
  flags: FlagCandidate[],
  extra: Partial<Pick<DetectorResult, "needsCorroboration" | "overrides">> = {},
): DetectorResult {
  const seen = new Set<string>();
  const unique = flags.filter((f) => (seen.has(f.reasonCode) ? false : (seen.add(f.reasonCode), true)));
  const penalty = unique.reduce((s, f) => s + f.penalty, 0);
  return {
    detectorName,
    detectorVersion,
    category,
    triggered: unique.length > 0,
    severity: maxSeverity(unique),
    penalty,
    reasonCodes: unique.map((f) => f.reasonCode),
    flags: unique,
    ...extra,
  };
}
