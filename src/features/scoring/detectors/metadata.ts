import type { ScoringConfig } from "../config";
import { buildResult, type DetectorResult, type FlagCandidate } from "../types";

export const METADATA_DETECTOR_VERSION = "metadata-1.0.0";

export interface OfferingMetadataContext {
  metadataStatus: "VERIFIED" | "UNVERIFIED" | "STALE" | "CONFLICT";
  campus: string;
  officialFormat: string | null;
  schedules: { dayOfWeek: string; period: number | null }[];
}

export interface MetadataClaims {
  claimedDay: string; // DayOfWeek | "UNKNOWN"
  claimedPeriod: number | null;
  claimedCampus: string; // Campus | "UNKNOWN"
  observedFormat: string;
}

/**
 * MetadataConsistencyDetector
 * - 年度・学期・クラスは offering_id からサーバー側で決定するため、クライアント値を照合対象にしない
 * - 曜日・時限・キャンパスは利用者が任意で申告した補助情報として、確認済みマスタとのみ照合する
 * - マスタが未確認・古い・矛盾の場合は減点せず確認フラグのみ
 * - 公式授業形態と実際の授業形態の不一致は減点しない（収集すべき重要な情報であるため）
 */
export function detectMetadata(ctx: OfferingMetadataContext, claims: MetadataClaims, cfg: ScoringConfig): DetectorResult {
  const flags: FlagCandidate[] = [];
  if (ctx.metadataStatus !== "VERIFIED") {
    flags.push({ flagType: "METADATA_UNKNOWN", severity: "INFO", reasonCode: `MASTER_${ctx.metadataStatus}`, penalty: 0 });
    return buildResult("MetadataConsistencyDetector", METADATA_DETECTOR_VERSION, "metadata", flags);
  }

  const timed = ctx.schedules.filter((s) => s.dayOfWeek !== "UNSPECIFIED");
  if (claims.claimedDay !== "UNKNOWN" && timed.length > 0) {
    const dayMatches = timed.some((s) => s.dayOfWeek === claims.claimedDay);
    const periodMatches =
      claims.claimedPeriod === null ||
      timed.some((s) => s.dayOfWeek === claims.claimedDay && (s.period === null || s.period === claims.claimedPeriod));
    if (!dayMatches || !periodMatches) {
      flags.push({
        flagType: "METADATA_MISMATCH",
        severity: "LOW",
        reasonCode: dayMatches ? "PERIOD_MISMATCH" : "DAY_MISMATCH",
        penalty: cfg.penalties.scheduleMismatch,
      });
    }
  }
  if (claims.claimedCampus !== "UNKNOWN" && ctx.campus !== "OTHER" && claims.claimedCampus !== ctx.campus) {
    flags.push({
      flagType: "METADATA_MISMATCH",
      severity: "LOW",
      reasonCode: "CAMPUS_MISMATCH",
      penalty: cfg.penalties.campusMismatch,
    });
  }
  if (ctx.officialFormat && claims.observedFormat !== "UNKNOWN" && ctx.officialFormat !== claims.observedFormat) {
    // 減点なしの情報フラグ（シラバスと実態の差異は有用な情報）
    flags.push({ flagType: "METADATA_MISMATCH", severity: "INFO", reasonCode: "FORMAT_DIFFERS_FROM_OFFICIAL", penalty: 0 });
  }
  return buildResult("MetadataConsistencyDetector", METADATA_DETECTOR_VERSION, "metadata", flags);
}
