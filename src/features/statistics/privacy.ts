import { GRADE_DISPLAY_BUCKETS, type GradeBucket } from "@/features/reviews/labels";
import { largestRemainderPercent } from "@/features/scoring/stats";

/**
 * 統計的プライバシー保護（再識別リスクの低減。形式的な差分プライバシーではない）。
 * 公開基準はこの関数群（統計生成処理）とバックエンド API で強制する。
 */

export interface PrivacyThresholds {
  minGroup: number; // 講義単位・GPA 帯別の最低件数（初期 10）
  minCell: number; // 成績分布の個別カテゴリ（初期 5）
}

/** 件数を区間で表示する（差分攻撃対策） */
export function countBand(n: number, minGroup: number): string {
  if (n < minGroup) return `${minGroup}件未満`;
  if (n < 20) return `${minGroup}〜19件`;
  if (n < 50) return "20〜49件";
  if (n < 100) return "50〜99件";
  return "100件以上";
}

/**
 * 補完的抑制：表示グループの合計を全体から差し引くと非表示グループ（少数）の件数・分布が逆算できる場合、
 * 逆算される残余が 0 または minGroup 以上になるまで、表示グループを小さい順に追加で非表示にする。
 */
export function complementarySuppression(
  total: number,
  groups: { key: string; count: number }[],
  minGroup: number,
): Set<string> {
  let visible = groups.filter((g) => g.count >= minGroup).sort((a, b) => a.count - b.count);
  for (;;) {
    const shown = visible.reduce((s, g) => s + g.count, 0);
    const remainder = total - shown;
    if (remainder === 0 || remainder >= minGroup || visible.length === 0) break;
    visible = visible.slice(1); // 最小の表示グループを非表示にして残余を大きくする
  }
  return new Set(visible.map((g) => g.key));
}

export interface PublicGradeDistribution {
  available: true;
  mergeLevel: 0 | 1 | 2;
  buckets: { key: string; label: string; percent: number }[];
}
export type GradeDistributionResult = PublicGradeDistribution | { available: false; reason: "INSUFFICIENT_DATA" | "PRIVACY" };

/** 事前定義した統合区分。0: S/A/B/C/不可、1: S・A / B・C / 不可、2: 合格(S〜C) / 不可 */
const MERGE_LEVELS: { key: string; label: string; members: GradeBucket[] }[][] = [
  GRADE_DISPLAY_BUCKETS.map((b) => ({ key: b, label: b === "FAIL" ? "不可" : b, members: [b] })),
  [
    { key: "S_A", label: "S・A", members: ["S", "A"] },
    { key: "B_C", label: "B・C", members: ["B", "C"] },
    { key: "FAIL", label: "不可", members: ["FAIL"] },
  ],
  [
    { key: "PASS", label: "合格（S〜C）", members: ["S", "A", "B", "C"] },
    { key: "FAIL", label: "不可", members: ["FAIL"] },
  ],
];

/**
 * 成績分布の公開判定。
 * - 有効回答（成績確定済み）が minGroup 未満なら非表示
 * - 各カテゴリの件数が 0 または minCell 以上となる最も細かい統合区分を採用（非表示セルを作らないため逆算不能）
 * - 全員が同一区分となる分布は同質性による属性推定につながるため、より粗い区分に統合する
 * - 統合後も基準を満たせなければ分布全体を非表示
 * - 割合は重み付き件数を正規化してから最大剰余法で丸める
 */
export function publicGradeDistribution(
  raw: Record<GradeBucket, number>,
  weighted: Record<GradeBucket, number>,
  n: number,
  t: PrivacyThresholds,
): GradeDistributionResult {
  if (n < t.minGroup) return { available: false, reason: "INSUFFICIENT_DATA" };
  for (let level = 0; level < MERGE_LEVELS.length; level++) {
    const groups = MERGE_LEVELS[level]!;
    const rawCounts = groups.map((g) => g.members.reduce((s, m) => s + raw[m], 0));
    const nonZero = rawCounts.filter((c) => c > 0).length;
    // 同質性による属性推定（全員が同一区分）を防ぐ：細かい区分では 2 区分以上を要求。
    // 最も粗い区分（合格/不可）では「全員合格」のみ許容し「全員不可」は非表示。
    const diverse = level < MERGE_LEVELS.length - 1 ? nonZero >= 2 : !(nonZero === 1 && rawCounts[1]! > 0);
    if (diverse && rawCounts.every((c) => c === 0 || c >= t.minCell)) {
      const wCounts = groups.map((g) => g.members.reduce((s, m) => s + weighted[m], 0));
      const percents = largestRemainderPercent(wCounts);
      return {
        available: true,
        mergeLevel: level as 0 | 1 | 2,
        buckets: groups.map((g, i) => ({ key: g.key, label: g.label, percent: percents[i]! })),
      };
    }
  }
  return { available: false, reason: "PRIVACY" };
}
