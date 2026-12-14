/**
 * Phase 2E：公開統計の組み合わせから「件数」と「各回答の件数」を復元できるかの評価（合成データ）。
 *
 *   pnpm tsx scripts/research/count-inference.ts [--trials=400] [--out=docs/research-results/stats-privacy]
 *
 * 件数は区間（10〜19 件等）でしか公開していないが、評点の分布（整数 %）・平均（0.1 刻み）・中央値の組から、
 * 区間内の件数 n が一意に決まると、各評点の件数が分かり、5 件単位の更新の前後差から「新しい 5 件の回答の内訳」が分かる。
 * 攻撃者が 5 件のうち 4 件を知っていれば（本人の投稿・友人の申告）、残り 1 件の回答が確定する。
 *
 * 公開値は本番の aggregate() / buildPublicStatistics()（src/features/statistics）で、割合の刻み（percentStep）だけを
 * 変えて作る（M0＝変更前の 1% 刻み、M2＝現行の 10% 刻み）。平均の刻みを変える M3/M4 は本番にない丸め方なので内部集計から作る。
 * 攻撃者は 3 つの評点（分布・平均・中央値）に加えて、週あたり学習時間の分布も件数 n の絞り込みに使う。
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { aggregate, type InternalAggregate, type StatReview } from "@/features/statistics/aggregate";
import { buildPublicStatistics } from "@/features/statistics/public";
import { largestRemainderPercent } from "@/features/scoring/stats";
import { roundedPercent } from "@/features/statistics/privacy";
import { mulberry32, normal, type Rng } from "../audit/synthetic";

const T = { minGroup: 10, minCell: 5 };
const STUDY = ["MIN_0_30", "MIN_30_60", "HOUR_1_2", "HOUR_2_4", "HOUR_4_6", "HOUR_6_PLUS"];

let seq = 0;
function makeReview(rng: Rng, mu: number[], weights: "equal" | "realistic"): StatReview {
  const r15 = (m: number) => Math.min(5, Math.max(1, Math.round(normal(rng, m, 0.9))));
  return {
    id: `r${seq++}`,
    qualityScore: weights === "equal" || rng() < 0.8 ? 100 : 65 + Math.floor(rng() * 31),
    freshness: 1,
    gpaBand: "FROM_3_0_TO_3_4",
    acquiredGrade: "A",
    perceivedDifficulty: r15(mu[0]!),
    workloadRating: r15(mu[1]!),
    evaluationClarity: r15(mu[2]!),
    weeklyStudyTime: STUDY[Math.min(5, Math.max(0, Math.round(normal(rng, mu[3]!, 1))))]!,
    assignmentFrequency: "WEEKLY",
    observedFormat: "IN_PERSON",
    attendanceFrequency: "MOST_CLASSES",
    attendanceRequired: "REQUIRED",
    attendanceMethods: ["LMS"],
    assessmentMethods: ["FINAL_EXAM"],
    midtermExam: "NO",
    finalExam: "YES",
    examFormats: ["WRITTEN"],
    midtermMaterialPolicy: "NO_EXAM",
    finalMaterialPolicy: "NOT_ALLOWED",
    groupWorkFrequency: "RARELY",
  };
}

/** 公開される評点の情報（攻撃者の観測） */
interface Obs {
  band: [number, number];
  ratings: { dist: number[] | null; mean: number | null; median: number | null }[];
  /** 週あたり学習時間の分布（公開順：重みの大きい順。表示されない区分は 0 件） */
  study: number[] | null;
}
interface Policy {
  name: string;
  /** 分布の丸め単位（%）。null は分布を公開しない */
  step: number | null;
  /** 平均の丸め単位 */
  meanStep: number;
  /** 本番の buildPublicStatistics を使う（M0） */
  production?: boolean;
}
export const POLICIES: Policy[] = [
  { name: "M0 変更前（1% 刻み・平均 0.1）", step: 1, meanStep: 0.1, production: true },
  { name: "M1 分布 5% 刻み・平均 0.1", step: 5, meanStep: 0.1, production: true },
  { name: "M2 現行（10% 刻み・平均 0.1）", step: 10, meanStep: 0.1, production: true },
  { name: "M3 分布 10% 刻み・平均 0.5", step: 10, meanStep: 0.5 },
  { name: "M4 分布なし・平均 0.5・中央値", step: null, meanStep: 0.5 },
];

const roundTo = (x: number, s: number) => Math.round(x / s) * s;
const bandOf = (label: string): [number, number] =>
  label.startsWith("10〜") ? [10, 19] : label.startsWith("20") ? [20, 49] : label.startsWith("50") ? [50, 99] : [100, 400];

function observe(reviews: StatReview[], p: Policy): Obs {
  const agg = aggregate(reviews);
  const step = p.step ?? 10;
  const pub = buildPublicStatistics({
    scope: "OFFERING",
    overall: agg,
    bySegment: {},
    metadataQuality: 1,
    thresholds: { ...T, percentStep: step },
    calculatedDate: "2026-12-07",
  });
  const o = pub.overall;
  const study = o.weeklyStudy?.distribution.map((d) => d.percent) ?? null;
  if (p.production) {
    return {
      band: bandOf(o.reviewCountBand),
      ratings: [o.difficulty, o.workload, o.clarity].map((r) => ({ dist: r?.distribution ?? null, mean: r?.mean ?? null, median: r?.median ?? null })),
      study,
    };
  }
  const pick = (a: InternalAggregate) => [a.difficulty, a.workload, a.clarity];
  return {
    band: bandOf(o.reviewCountBand),
    ratings: pick(agg).map((r) => ({
      dist: p.step === null ? null : roundedPercent(r.weightedCounts, p.step),
      mean: r.weightedMean === null ? null : roundTo(r.weightedMean, p.meanStep),
      median: r.median,
    })),
    study: p.step === null ? null : study,
  };
}

/** 学習時間の分布（公開順）と一致する件数ベクトルが n 件で存在するか */
function studyConsistent(n: number, dist: number[], p: Policy, tolerant: boolean): boolean {
  const step = p.step ?? 1;
  const k = dist.length;
  if (k === 0 || n < k) return k === 0;
  const ranges = dist.map((d) => {
    const center = (d * n) / 100;
    const w = (step * n) / 100 + 1;
    return [Math.max(1, Math.floor(center - w)), Math.min(n, Math.ceil(center + w))] as const;
  });
  const c = new Array<number>(k).fill(0);
  const rec = (i: number, left: number, prev: number): boolean => {
    if (i === k - 1) {
      if (left < ranges[i]![0] || left > ranges[i]![1] || left > prev) return false;
      c[i] = left;
      if (tolerant) return c.every((v, j) => Math.abs((100 * v) / n - dist[j]!) <= step / 2 + 1);
      const d = step === 1 ? largestRemainderPercent(c) : roundedPercent(c, step);
      return d.every((v, j) => v === dist[j]);
    }
    for (let v = ranges[i]![0]; v <= Math.min(ranges[i]![1], left, prev); v++) {
      c[i] = v;
      if (rec(i + 1, left - v, tolerant ? n : v)) return true;
    }
    return false;
  };
  return rec(0, n, n);
}

/** 等重み（全件品質 100）を仮定して、件数 n・件数ベクトル c が観測と一致するか */
function consistent(c: number[], n: number, o: { dist: number[] | null; mean: number | null; median: number | null }, p: Policy, tolerant: boolean): boolean {
  const mean = c.reduce((s, v, i) => s + v * (i + 1), 0) / n;
  const pm = p.production ? Math.round(mean * 10) / 10 : roundTo(mean, p.meanStep);
  if (o.mean !== null && (tolerant ? Math.abs(mean - o.mean) > p.meanStep / 2 + 0.05 : Math.abs(pm - o.mean) > 1e-9)) return false;
  if (o.median !== null) {
    let acc = 0;
    let med = 5;
    for (let i = 0; i < 5; i++) {
      acc += c[i]!;
      if (acc >= n / 2) {
        med = i + 1;
        break;
      }
    }
    if (!tolerant && med !== o.median) return false;
  }
  if (o.dist) {
    if (tolerant) {
      const step = p.step ?? 1;
      for (let i = 0; i < 5; i++) if (Math.abs((100 * c[i]!) / n - o.dist[i]!) > step / 2 + 1) return false;
    } else {
      const d = p.step === 1 ? largestRemainderPercent(c) : roundedPercent(c, p.step!);
      for (let i = 0; i < 5; i++) if (d[i] !== o.dist[i]) return false;
    }
  }
  return true;
}

/** 件数 n のときに観測と一致する件数ベクトルを列挙（上限を超えたら打ち切り） */
function vectorsFor(n: number, o: Obs["ratings"][number], p: Policy, tolerant: boolean, limit = 50): number[][] {
  const out: number[][] = [];
  const ranges = [0, 1, 2, 3, 4].map((i) => {
    if (!o.dist) return [0, n];
    const center = (o.dist[i]! * n) / 100;
    const w = ((p.step ?? 1) * n) / 100 + 1;
    return [Math.max(0, Math.floor(center - w)), Math.min(n, Math.ceil(center + w))];
  });
  const c = [0, 0, 0, 0, 0];
  const rec = (i: number, left: number) => {
    if (out.length > limit) return;
    if (i === 4) {
      if (left < ranges[4]![0]! || left > ranges[4]![1]!) return;
      c[4] = left;
      if (consistent(c, n, o, p, tolerant)) out.push([...c]);
      return;
    }
    for (let v = ranges[i]![0]!; v <= Math.min(ranges[i]![1]!, left); v++) {
      c[i] = v;
      rec(i + 1, left - v);
    }
  };
  rec(0, n);
  return out;
}

function attack(o: Obs, p: Policy, tolerant: boolean) {
  const candidates: { n: number; vectors: number[][][] }[] = [];
  for (let n = o.band[0]; n <= o.band[1]; n++) {
    if (o.study && !studyConsistent(n, o.study, p, tolerant)) continue;
    const vs = o.ratings.map((r) => vectorsFor(n, r, p, tolerant));
    if (vs.every((v) => v.length > 0)) candidates.push({ n, vectors: vs });
  }
  return candidates;
}

function trial(rng: Rng, p: Policy, weights: "equal" | "realistic", tolerant: boolean) {
  const n0 = 10 + Math.floor(rng() * 85);
  const mu = [1.5 + rng() * 3, 1.5 + rng() * 3, 2 + rng() * 2.5, 1 + rng() * 3];
  const before = Array.from({ length: n0 }, () => makeReview(rng, mu, weights));
  const batch = Array.from({ length: 5 }, () => makeReview(rng, mu, weights));
  const after = [...before, ...batch];
  const ob = observe(before, p);
  const oa = observe(after, p);
  const cb = attack(ob, p, tolerant);
  const ca = attack(oa, p, tolerant);
  const nUnique = cb.length === 1 && cb[0]!.n === n0;
  // 前後とも件数・件数ベクトルが一意 → 新しい 5 件の各評点の内訳が確定
  const exact = (cs: typeof cb) => cs.length === 1 && cs[0]!.vectors.every((v) => v.length === 1);
  const batchRevealed = exact(cb) && exact(ca) && ca[0]!.n - cb[0]!.n === 5;
  // 評点の内訳が確定し、攻撃者が 4 件を知っていれば 5 件目の難易度が確定（正しいか検証）
  let fifthCorrect = false;
  if (batchRevealed) {
    const diff = ca[0]!.vectors[0]![0]!.map((v, i) => v - cb[0]!.vectors[0]![0]![i]!);
    for (const r of batch.slice(0, 4)) diff[r.perceivedDifficulty! - 1]! -= 1;
    const k = diff.findIndex((v) => v === 1);
    fifthCorrect = k + 1 === batch[4]!.perceivedDifficulty && diff.filter((v) => v !== 0).length === 1;
  }
  const homogeneous = batch.every((r) => r.perceivedDifficulty === batch[0]!.perceivedDifficulty);
  // 表示の誤差（実際の重み付き割合との差、% ポイント）
  const agg = aggregate(before);
  const tw = agg.difficulty.weightedCounts.reduce((a, b) => a + b, 0);
  const truePct = agg.difficulty.weightedCounts.map((w) => (100 * w) / tw);
  const shown = ob.ratings[0]!.dist;
  const displayErrorPp = shown ? shown.reduce((s, v, i) => s + Math.abs(v - truePct[i]!), 0) / 5 : null;
  const meanErr = Math.abs((ob.ratings[0]!.mean ?? 0) - (agg.difficulty.weightedMean ?? 0));
  return { n0, candidates: cb.length, nUnique, batchRevealed, fifthCorrect, homogeneous, displayErrorPp, meanErr };
}

function main() {
  const trials = Number(process.argv.find((a) => a.startsWith("--trials="))?.slice(9) ?? 400);
  const outDir = process.argv.find((a) => a.startsWith("--out="))?.slice(6) ?? "docs/research-results/stats-privacy";
  mkdirSync(outDir, { recursive: true });
  const rows: Record<string, unknown>[] = [];
  for (const p of POLICIES)
    for (const weights of ["equal", "realistic"] as const)
      for (const tolerant of [false, true]) {
        if (weights === "equal" && tolerant) continue; // 等重みでは厳密な攻撃が最強
        const rng = mulberry32(20261207);
        const rs = Array.from({ length: trials }, () => trial(rng, p, weights, tolerant));
        const rate = (f: (r: (typeof rs)[number]) => boolean) => Math.round((rs.filter(f).length / rs.length) * 1000) / 1000;
        const avg = (xs: (number | null)[]) => {
          const v = xs.filter((x): x is number => x !== null);
          return v.length ? Math.round((v.reduce((a, b) => a + b, 0) / v.length) * 100) / 100 : null;
        };
        const row = {
          policy: p.name,
          weights,
          attacker: tolerant ? "許容幅つき（重みの違いを考慮）" : "厳密（等重みを仮定）",
          trials,
          nIdentified: rate((r) => r.nUnique),
          meanCandidates: avg(rs.map((r) => r.candidates)),
          batchCompositionRevealed: rate((r) => r.batchRevealed),
          fifthAnswerInferredWith4Known: rate((r) => r.fifthCorrect),
          homogeneousBatch: rate((r) => r.homogeneous),
          displayErrorPp: avg(rs.map((r) => r.displayErrorPp)),
          meanDisplayError: avg(rs.map((r) => r.meanErr)),
        };
        rows.push(row);
        console.log(JSON.stringify(row));
      }
  writeFileSync(`${outDir}/count-inference.json`, JSON.stringify({ note: "合成データ。件数 n は 10〜94 の一様分布、評点は正規ノイズ。", rows }, null, 1));
  const cols = Object.keys(rows[0]!);
  writeFileSync(`${outDir}/count-inference.csv`, [cols.join(","), ...rows.map((r) => cols.map((c) => JSON.stringify(r[c] ?? "")).join(","))].join("\n"));
}

if (process.argv[1]?.endsWith("count-inference.ts")) main();
