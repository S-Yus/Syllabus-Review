/**
 * Phase 2E：差分プライバシー（DP）を公開統計に適用した場合の精度の見積もり（解析計算。乱数なし）。
 *
 *   pnpm tsx scripts/research/dp-utility.ts [--out=docs/research-results/stats-privacy]
 *
 * 保護単位は「1 件のレビュー」（追加・削除で隣接）。同一学生の複数レビューを束ねられないため、学生単位の DP は主張できない
 * （docs/DIFFERENTIAL_PRIVACY_STUDY.md）。
 *
 * 感度（1 件のレビューの追加・削除で公開ヒストグラムの件数が変わる量）は、src/features/statistics/aggregate.ts と
 * src/features/reviews/schema.ts から数える：
 *  - 1 区分（全体または GPA 帯）あたり：評点 3 + 学習時間 1 + 単一選択の事実 9 + 成績 1 = 14 個のヒストグラムに各 1、
 *    複数選択（出席方法 ≤9、評価方法 ≤11、試験形式 ≤7）は選んだ数だけ 1 ずつ。
 *  - 1 件は「全体」と「自分の GPA 帯」の 2 区分、さらに開講クラス別と年度横断の 2 集計に入る（×4）。
 */
import { mkdirSync, writeFileSync } from "node:fs";

const SINGLE_HISTS = 14;
const MULTI_MAX = [9, 11, 7];
const COPIES = 4; // 全体＋GPA 帯 × 開講クラス別＋年度横断

interface Release {
  name: string;
  l1: number;
  l2: number;
}
const RELEASES: Release[] = [
  {
    name: "R1 現行の公開項目すべて（複数選択は最大数）",
    l1: COPIES * (SINGLE_HISTS + MULTI_MAX.reduce((a, b) => a + b, 0)),
    l2: Math.sqrt(COPIES * (SINGLE_HISTS + MULTI_MAX.reduce((a, b) => a + b, 0))),
  },
  {
    // 複数選択を 1/k ずつに正規化すると L1 は各 1、L2² は k·(1/k)² = 1/k ≤ 1
    name: "R2 現行項目・複数選択を 1 件 1 票に正規化",
    l1: COPIES * (SINGLE_HISTS + MULTI_MAX.length),
    l2: Math.sqrt(COPIES * (SINGLE_HISTS + MULTI_MAX.length)),
  },
  { name: "R3 開講クラス別の全体のみ・評点 3 項目のみ", l1: 3, l2: Math.sqrt(3) },
];

const EPS = [0.1, 0.5, 1, 2, 4, 8];
const NS = [10, 20, 50, 100, 200, 500];
const DELTA = 1e-6;
/** 週 1 回、1 年（52 回）公開 */
const RELEASES_PER_YEAR = 52;
/** 2 分木による逐次集計（continual counting）では 1 件が関わる節点数は ⌈log2 T⌉ + 1 */
const TREE_NODES = Math.ceil(Math.log2(RELEASES_PER_YEAR)) + 1;

/** (ε, δ) から zCDP の ρ を逆算する（ε = ρ + 2√(ρ ln(1/δ))） */
function rhoFor(eps: number, delta: number): number {
  const L = Math.log(1 / delta);
  const s = -Math.sqrt(L) + Math.sqrt(L + eps); // √ρ
  return s * s;
}

/** 1 ビンあたりのノイズの標準偏差（件数単位） */
function laplaceStd(l1: number, eps: number): number {
  return Math.SQRT2 * (l1 / eps);
}
function gaussianStd(l2: number, rho: number): number {
  return l2 / Math.sqrt(2 * rho);
}

/** 標準偏差 σ（件数）のノイズで、n 件のヒストグラムの割合 1 ビンあたりの平均絶対誤差（% ポイント） */
const ppError = (sigma: number, n: number) => (100 * sigma * Math.sqrt(2 / Math.PI)) / n;
/** 1〜5 の評点の平均の誤差（標準偏差）。Σ(v-3)² = 10 として線形近似 */
const meanError = (sigma: number, n: number) => (sigma * Math.sqrt(10)) / n;

function main() {
  const outDir = process.argv.find((a) => a.startsWith("--out="))?.slice(6) ?? "docs/research-results/stats-privacy";
  mkdirSync(outDir, { recursive: true });
  const rows: Record<string, string | number>[] = [];
  for (const rel of RELEASES)
    for (const eps of EPS)
      for (const accounting of ["1 回の公開", "年 52 回（単純合成）", "年 52 回（2 分木）"] as const) {
        // 年間の総予算 eps を各公開に配分したときの、1 回あたりの予算
        const k = accounting === "1 回の公開" ? 1 : accounting === "年 52 回（単純合成）" ? RELEASES_PER_YEAR : TREE_NODES;
        const lap = laplaceStd(rel.l1 * k, eps); // 単純合成：k 回の公開を感度 k 倍として扱うのと同じ
        const rho = rhoFor(eps, DELTA) / k;
        const gau = gaussianStd(rel.l2, rho);
        for (const n of NS)
          rows.push({
            release: rel.name,
            l1: rel.l1,
            l2: Math.round(rel.l2 * 100) / 100,
            epsilon: eps,
            delta: DELTA,
            accounting,
            n,
            laplaceSigmaCounts: Math.round(lap * 10) / 10,
            laplacePpPerBin: Math.round(ppError(lap, n) * 10) / 10,
            laplaceMeanErr: Math.round(meanError(lap, n) * 100) / 100,
            gaussianSigmaCounts: Math.round(gau * 10) / 10,
            gaussianPpPerBin: Math.round(ppError(gau, n) * 10) / 10,
            gaussianMeanErr: Math.round(meanError(gau, n) * 100) / 100,
          });
      }
  writeFileSync(
    `${outDir}/dp-utility.json`,
    JSON.stringify(
      {
        note: "解析計算。保護単位はレビュー 1 件（追加・削除）。学生単位ではない。誤差は 1 ビンの割合の平均絶対誤差（pp）と、1〜5 評点の平均の標準偏差。ノイズ後処理（負値の切り捨て・正規化）は考慮しない。",
        delta: DELTA,
        releasesPerYear: RELEASES_PER_YEAR,
        treeNodes: TREE_NODES,
        rows,
      },
      null,
      1,
    ),
  );
  const cols = Object.keys(rows[0]!);
  writeFileSync(`${outDir}/dp-utility.csv`, [cols.join(","), ...rows.map((r) => cols.map((c) => JSON.stringify(r[c])).join(","))].join("\n"));
  for (const r of rows.filter((r) => r.epsilon === 1 || r.epsilon === 8).filter((r) => r.n === 20 || r.n === 100))
    console.log(`${r.release} ε=${r.epsilon} ${r.accounting} n=${r.n}: Lap ${r.laplacePpPerBin}pp/mean±${r.laplaceMeanErr}  Gau ${r.gaussianPpPerBin}pp/mean±${r.gaussianMeanErr}`);
}

main();
