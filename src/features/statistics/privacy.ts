import { GRADE_DISPLAY_BUCKETS, type GradeBucket } from "@/features/reviews/labels";

/**
 * 統計的プライバシー保護（再識別リスクの低減。形式的な差分プライバシーではない）。
 * 公開基準はこの関数群（統計生成処理）とバックエンド API で強制する。
 */

export interface PrivacyThresholds {
  minGroup: number; // 講義単位・GPA 帯別の最低件数（初期 10）
  minCell: number; // 成績分布の個別カテゴリ（初期 5）
  /** 公開する割合の刻み（%）。省略時は PUBLIC_PERCENT_STEP */
  percentStep?: number;
}

/**
 * 公開する割合の刻み（%）。1% 刻みでは、割合・平均・中央値の組から区間内の件数と各回答の件数を逆算でき、
 * 5 件単位の更新の前後差から新しい回答の内訳が分かる場合があった（Phase 2E、docs/DIFFERENTIAL_PRIVACY_STUDY.md）。
 */
export const PUBLIC_PERCENT_STEP = 10;

/**
 * step % 刻みの最大剰余法（合計 100 を保証）。step=1 は largestRemainderPercent と同じ。
 * 刻みを粗くすると、割合と平均の組から件数・各回答の件数を逆算しにくくなる（docs/DIFFERENTIAL_PRIVACY_STUDY.md）。
 */
export function roundedPercent(counts: readonly number[], step: number): number[] {
  if (!(step > 0) || 100 % step !== 0) throw new RangeError("step must divide 100");
  const units = 100 / step;
  const total = counts.reduce((a, b) => a + b, 0);
  if (total === 0) return counts.map(() => 0);
  const raw = counts.map((c) => (c / total) * units);
  const floors = raw.map(Math.floor);
  let remaining = units - floors.reduce((a, b) => a + b, 0);
  const order = raw.map((r, i) => [r - Math.floor(r), i] as const).sort((a, b) => b[0] - a[0] || a[1] - b[1]);
  for (const [, i] of order) {
    if (remaining <= 0) break;
    floors[i]! += 1;
    remaining--;
  }
  return floors.map((f) => f * step);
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
 * 件数区間から分かる、評点の平均の「偶然のばらつき」の目安（Phase 2F）。
 * 公開済みの件数区間だけから決まり、区間内の件数や有効サンプルサイズは使わない（件数の推定に使われないため）。
 * 目安は 1〜5 の評点の標準偏差を 1 と仮定した 95% の幅（1.96/√n）を区間の下端で計算し、切り上げたもの。
 * 自己選択（投稿する人の偏り）・同一人物の複数投稿・虚偽の回答による偏りは含まない。
 */
export function samplingUncertaintyHint(band: string): string | null {
  if (band.endsWith("件未満")) return null;
  if (band.startsWith("100")) return "件数が比較的多く、偶然のばらつきは平均で ±0.2 程度以下と見込まれます。";
  if (band.startsWith("50")) return "偶然のばらつきだけでも、平均は ±0.3 程度動きうる件数です。";
  if (band.startsWith("20")) return "偶然のばらつきだけでも、平均は ±0.4 程度動きうる件数です。";
  return "件数が少ないため、偶然のばらつきだけでも平均は ±0.6 程度動きえます。分布もあわせて確認してください。";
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
      const percents = roundedPercent(wCounts, t.percentStep ?? PUBLIC_PERCENT_STEP);
      return {
        available: true,
        mergeLevel: level as 0 | 1 | 2,
        buckets: groups.map((g, i) => ({ key: g.key, label: g.label, percent: percents[i]! })),
      };
    }
  }
  return { available: false, reason: "PRIVACY" };
}
