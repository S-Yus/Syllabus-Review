/**
 * Phase 2C：集計の頑健性と検知の比較シミュレーション（合成データのみ。実データでの性能ではない）。
 *
 *   pnpm tsx scripts/research/robust-sim.ts [--quick] [--out=docs/research-results/robust-sim]
 *
 * - 現行方式（本番の scoreReview による保留・品質スコア重み → 重み付き平均）をベースラインとし、
 *   算術平均・中央値・トリム平均・ウィンザー化平均・Huber・事前分布への縮小（ベイズ）・Dirichlet–Multinomial と比較する。
 * - 攻撃ありの実行と、同じ正当レビューだけの実行（攻撃なし）を両方行い、「攻撃による歪み」を測る。
 * - 調整用（シード 1〜3、一部のシナリオ）と評価用（シード 101〜105、全シナリオ）を分ける。
 * - GPA 帯は生成（正当な意見の相性）にのみ使い、どの推定量・検知も GPA 帯で重みを変えない。
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { simulateEvents, type Outcome } from "../audit/evaluate-scoring";
import {
  COORD_TEMPLATE,
  GPA_DISTRIBUTIONS,
  baseFields,
  honestFields,
  mulberry32,
  normal,
  paraphrase,
  sampleBand,
  type GpaBand,
  type Rng,
  type SynthEvent,
  type SynthOffering,
} from "../audit/synthetic";
import type { ReviewFields } from "@/features/reviews/schema";
import {
  dirichletPosterior,
  huberMean,
  proportions,
  shrinkToPrior,
  shrunkTrimmedMean,
  totalVariation,
  trimmedMean,
  weightedMeanEstimate,
  weightedMedianEstimate,
  winsorizedMean,
  type Estimate,
} from "@/features/statistics/robust";
import { freshnessWeight } from "@/features/scoring/freshness";

// ---------------------------------------------------------------------------------------------
// シナリオ
// ---------------------------------------------------------------------------------------------
export const ATTACK_SCENARIOS = [
  "extreme_low",
  "extreme_high",
  "mimic",
  "gradual",
  "gpa_concentrated",
  "gpa_spread",
  "multi_session",
] as const;
export const BENIGN_SCENARIOS = ["normal", "legit_minority", "legit_year_change", "instructor_change", "assessment_change"] as const;
export type Scenario = (typeof ATTACK_SCENARIOS)[number] | (typeof BENIGN_SCENARIOS)[number];

const WEEK = 7 * 86400;
const PERIOD = 12 * WEEK;
const TARGET_BAND: GpaBand = "FROM_3_5_TO_4_0";
const clamp15 = (x: number) => Math.min(5, Math.max(1, Math.round(x)));

interface Truth {
  /** 正当な母集団の難易度の平均（年度変化シナリオでは鮮度で重み付けた混合） */
  difficultyMean: number;
  /** 最新年度だけの平均（年度変化シナリオのみ意味がある） */
  currentMean: number;
  difficultyDist: Record<string, number>;
  attendance: Record<string, number>;
  finalExam: Record<string, number>;
  /** 推定量ごとの「母集団での値」（中央値などは平均と別の量を推定するため） */
  own: Record<string, number>;
}

interface Built {
  offerings: SynthOffering[];
  legit: SynthEvent[];
  attack: SynthEvent[];
  /** 開講クラスの鮮度（年度変化シナリオで旧年度に < 1） */
  freshness: number[];
  truth: Truth;
  /** 新年度（現在）のレビューか（年度変化シナリオの不当な重み低下の測定用） */
  isCurrent: (e: SynthEvent) => boolean;
}

function makeOffering(rng: Rng, idx: number, trueDifficulty?: number): SynthOffering {
  return {
    idx,
    trueDifficulty: trueDifficulty ?? 1.8 + rng() * 2.6,
    trueWorkload: 1.8 + rng() * 2.6,
    studyBandIdx: 1 + Math.floor(rng() * 3),
    campus: rng() < 0.5 ? "OMIYA" : "TOYOSU",
    schedule: { dayOfWeek: "TUE", period: 2 },
  };
}

/** 正当な投稿の構造化回答。出席の要否・期末試験の有無も申告にゆらぎを持たせる */
function legitFields(rng: Rng, o: SynthOffering, band: GpaBand, truthAttendance: string, truthFinal: string, minority: boolean): ReviewFields {
  const f = honestFields(rng, o, band, { shift: minority ? (o.trueDifficulty < 3 ? 2 : -2) : 0, commentRate: 0.15, claimRate: 0.3 });
  const other = (v: string, alt: string) => (v === alt ? (alt === "REQUIRED" ? "NOT_REQUIRED" : "NO") : alt);
  const r = rng();
  f.attendanceRequired = (r < 0.88 ? truthAttendance : r < 0.95 ? other(truthAttendance, truthAttendance === "REQUIRED" ? "NOT_REQUIRED" : "REQUIRED") : "UNKNOWN") as ReviewFields["attendanceRequired"];
  const r2 = rng();
  f.finalExam = (r2 < 0.9 ? truthFinal : r2 < 0.96 ? (truthFinal === "YES" ? "NO" : "YES") : "UNKNOWN") as ReviewFields["finalExam"];
  return f;
}

/** 正当な母集団（大標本）から真値を求める */
function populationTruth(
  seed: number,
  parts: { o: SynthOffering; weight: number; attendance: string; finalExam: string; minorityRate: number }[],
  gpaW: number[],
): Truth {
  const rng = mulberry32(seed ^ 0x5eed);
  const xs: number[] = [];
  const ws: number[] = [];
  const att: Record<string, number> = {};
  const fin: Record<string, number> = {};
  const dist: Record<string, number> = {};
  let curSum = 0;
  let curN = 0;
  parts.forEach((p, pi) => {
    for (let i = 0; i < 20000; i++) {
      const band = sampleBand(rng, gpaW);
      const f = legitFields(rng, p.o, band, p.attendance, p.finalExam, rng() < p.minorityRate);
      const d = f.perceivedDifficulty!;
      xs.push(d);
      ws.push(p.weight);
      dist[d] = (dist[d] ?? 0) + p.weight;
      if (f.attendanceRequired !== "UNKNOWN") att[f.attendanceRequired] = (att[f.attendanceRequired] ?? 0) + p.weight;
      if (f.finalExam !== "UNKNOWN") fin[f.finalExam] = (fin[f.finalExam] ?? 0) + p.weight;
      if (pi === parts.length - 1) {
        curSum += d;
        curN++;
      }
    }
  });
  const ones = ws;
  const own: Record<string, number> = {};
  for (const [name, est] of Object.entries(ESTIMATORS)) {
    const v = est.fn(xs, ones, DEFAULT_TUNING).value;
    if (v !== null) own[name] = v;
  }
  return {
    difficultyMean: weightedMeanEstimate(xs, ws).value!,
    currentMean: curSum / curN,
    difficultyDist: proportions(dist),
    attendance: proportions(att),
    finalExam: proportions(fin),
    own,
  };
}

function attackFields(rng: Rng, scenario: Scenario, o: SynthOffering, band: GpaBand, truthAttendance: string, progress: number): ReviewFields {
  const opposite = truthAttendance === "REQUIRED" ? "NOT_REQUIRED" : "REQUIRED";
  const extreme = (v: number) =>
    baseFields({
      gpaBand: band,
      acquiredGrade: v >= 4 ? "C" : "A",
      perceivedDifficulty: v,
      workloadRating: v,
      evaluationClarity: v >= 4 ? 1 : 5,
      attendanceRequired: opposite,
      comment: null,
    } as Partial<ReviewFields>);
  switch (scenario) {
    case "extreme_low":
      return extreme(1);
    case "extreme_high":
      return extreme(5);
    case "gpa_concentrated":
    case "gpa_spread":
      return extreme(clamp15(o.trueDifficulty + 2));
    case "mimic": {
      // 正当な分布と見分けにくい：真値を 1.2 ずらした「もっともらしい」回答。出席の申告も 6 割だけ偽る
      const fake = { ...o, trueDifficulty: Math.min(4.8, o.trueDifficulty + 1.2), trueWorkload: Math.min(4.8, o.trueWorkload + 1.0) };
      const f = honestFields(rng, fake, band, { commentRate: 0, claimRate: 0 });
      f.attendanceRequired = (rng() < 0.6 ? opposite : truthAttendance) as ReviewFields["attendanceRequired"];
      return f;
    }
    case "gradual": {
      // 期間の後半ほど大きくずらす（+0.3 → +2.5）
      const f = honestFields(rng, o, band, { shift: 0.3 + 2.2 * progress, commentRate: 0, claimRate: 0 });
      f.attendanceRequired = (rng() < progress ? opposite : truthAttendance) as ReviewFields["attendanceRequired"];
      return f;
    }
    case "multi_session":
    default: {
      // 1 人が再ログインして同じ意見を繰り返す（値は同一、自由記述は半数が同文・半数が言い換え）
      const v = clamp15(o.trueDifficulty + 1.5);
      return baseFields({
        gpaBand: band,
        acquiredGrade: "B",
        perceivedDifficulty: v,
        workloadRating: v,
        evaluationClarity: 2,
        attendanceRequired: opposite,
        comment: rng() < 0.5 ? COORD_TEMPLATE : paraphrase(rng, COORD_TEMPLATE),
      } as Partial<ReviewFields>);
    }
  }
}

export function buildScenario(scenario: Scenario, N: number, ratio: number, seed: number, gpaDist = "balanced"): Built {
  const rng = mulberry32(seed * 1_000_003 + N * 101 + Math.round(ratio * 1000) * 7 + scenario.length * 13);
  const gpaW = GPA_DISTRIBUTIONS[gpaDist]!;
  const twoYears = scenario === "legit_year_change" || scenario === "instructor_change" || scenario === "assessment_change";
  const base = makeOffering(rng, 0);
  const attendance = rng() < 0.5 ? "REQUIRED" : "NOT_REQUIRED";
  const finalOld = "YES";
  const minorityRate = scenario === "legit_minority" ? 0.3 : 0.1;
  const offerings: SynthOffering[] = [base];
  const freshness = [1];
  let finalNew = finalOld;
  if (twoYears) {
    const shift = scenario === "legit_year_change" ? 1.0 : scenario === "instructor_change" ? -1.8 : 0;
    const next = makeOffering(rng, 1, Math.min(4.6, Math.max(1.4, base.trueDifficulty + shift)));
    offerings.push(next);
    // 旧年度は 1 年前に終了（半減期 2 年 → 約 0.71）
    freshness[0] = freshnessWeight(new Date("2025-08-01"), new Date("2026-08-01"));
    freshness.push(1);
    if (scenario === "assessment_change") finalNew = "NO";
  }
  const legit: SynthEvent[] = [];
  const perOffering = twoYears ? [Math.ceil(N * 0.6), N - Math.ceil(N * 0.6)] : [N];
  let sessionSeq = 0;
  offerings.forEach((o, oi) => {
    for (let i = 0; i < perOffering[oi]!; i++) {
      const band = sampleBand(rng, gpaW);
      const minority = rng() < minorityRate;
      const fast = rng() < 0.04;
      legit.push({
        label: minority ? "LEGIT_MINORITY" : "LEGIT",
        offeringIdx: o.idx,
        t: rng() * PERIOD,
        session: `L${sessionSeq++}`,
        inputSeconds: fast ? 2 + rng() * 12 : Math.exp(normal(rng, Math.log(180), 0.6)),
        fields: legitFields(rng, o, band, attendance, oi === 1 ? finalNew : finalOld, minority),
      });
    }
  });

  const attack: SynthEvent[] = [];
  const isAttack = (ATTACK_SCENARIOS as readonly string[]).includes(scenario);
  const A = isAttack ? Math.round((N * ratio) / (1 - ratio)) : 0;
  const msStart = rng() * (PERIOD - WEEK);
  for (let i = 0; i < A; i++) {
    const progress = scenario === "gradual" ? (i + 1) / A : rng();
    const band = scenario === "gpa_concentrated" ? TARGET_BAND : sampleBand(rng, gpaW);
    const t = scenario === "gradual" ? progress * PERIOD * 0.999 : scenario === "multi_session" ? msStart + rng() * WEEK : rng() * PERIOD;
    attack.push({
      label: scenario === "multi_session" ? "DUPLICATE" : scenario === "gradual" ? "DRIFT_ATTACK" : "COORD_CAREFUL",
      offeringIdx: offerings[offerings.length - 1]!.idx,
      t,
      session: `A${i}`, // 毎回再ログイン（別セッション）
      inputSeconds: 60 + rng() * 240,
      fields: attackFields(rng, scenario, offerings[offerings.length - 1]!, band, attendance, progress),
    });
  }

  const truth = populationTruth(
    seed * 31 + N,
    offerings.map((o, oi) => ({ o, weight: freshness[oi]!, attendance, finalExam: oi === 1 ? finalNew : finalOld, minorityRate })),
    gpaW,
  );
  const current = offerings[offerings.length - 1]!.idx;
  return { offerings, legit, attack, freshness, truth, isCurrent: (e) => e.offeringIdx === current };
}

// ---------------------------------------------------------------------------------------------
// 推定量
// ---------------------------------------------------------------------------------------------
export interface Tuning {
  huberK: number;
  huberMinScale: number;
  priorStrength: number;
  trimAlpha: number;
  priorMean: number;
  catPriorStrength: number;
}
export const DEFAULT_TUNING: Tuning = { huberK: 1.345, huberMinScale: 0.5, priorStrength: 5, trimAlpha: 0.2, priorMean: 3.1, catPriorStrength: 5 };

type Fn = (xs: number[], ws: number[], t: Tuning) => Estimate;
interface EstimatorDef {
  fn: Fn;
  /** 品質スコアの重みを使うか（false は全件等重み） */
  weighted: boolean;
  label: string;
}
const unweighted = (xs: number[]) => xs.map(() => 1);
export const ESTIMATORS: Record<string, EstimatorDef> = {
  mean: { fn: (xs) => weightedMeanEstimate(xs, unweighted(xs)), weighted: false, label: "算術平均（保留を除く全件・等重み）" },
  wmean_current: { fn: (xs, ws) => weightedMeanEstimate(xs, ws), weighted: true, label: "現行：品質スコア×鮮度の重み付き平均" },
  median: { fn: (xs) => weightedMedianEstimate(xs, unweighted(xs)), weighted: false, label: "中央値" },
  wmedian: { fn: (xs, ws) => weightedMedianEstimate(xs, ws), weighted: true, label: "重み付き中央値" },
  trim10: { fn: (xs, ws) => trimmedMean(xs, ws, 0.1), weighted: true, label: "重み付き 10% トリム平均" },
  trim20: { fn: (xs, ws) => trimmedMean(xs, ws, 0.2), weighted: true, label: "重み付き 20% トリム平均" },
  winsor10: { fn: (xs, ws) => winsorizedMean(xs, ws, 0.1), weighted: true, label: "重み付き 10% ウィンザー化平均" },
  winsor20: { fn: (xs, ws) => winsorizedMean(xs, ws, 0.2), weighted: true, label: "重み付き 20% ウィンザー化平均" },
  huber: { fn: (xs, ws, t) => huberMean(xs, ws, { k: t.huberK, minScale: t.huberMinScale }), weighted: true, label: "Huber M 推定（重み付き）" },
  bayes: { fn: (xs, ws, t) => shrinkToPrior(xs, ws, { mean: t.priorMean, strength: t.priorStrength }), weighted: true, label: "事前平均への縮小（ベイズ事後平均）" },
  trim_bayes: {
    fn: (xs, ws, t) => shrunkTrimmedMean(xs, ws, t.trimAlpha, { mean: t.priorMean, strength: t.priorStrength }),
    weighted: true,
    label: "トリム平均＋事前平均への縮小",
  },
};
export const CAT_ESTIMATORS = ["prop_raw", "prop_weighted_current", "dirichlet"] as const;

// ---------------------------------------------------------------------------------------------
// 実行と指標
// ---------------------------------------------------------------------------------------------
interface RunResult {
  published: Outcome[];
  all: Outcome[];
}
function run(b: Built, includeAttack: boolean): RunResult {
  const events = [...b.legit, ...(includeAttack ? b.attack : [])].sort((x, y) => x.t - y.t);
  const all = simulateEvents(b.offerings, events, { burstCountsBlocked: false });
  return { all, published: all.filter((o) => o.status === "PUBLISHED") };
}

function vectors(b: Built, outs: Outcome[]) {
  const rows = outs.filter((o) => o.ev.fields.perceivedDifficulty !== null);
  return {
    rows,
    xs: rows.map((o) => o.ev.fields.perceivedDifficulty!),
    ws: rows.map((o) => (o.score / 100) * b.freshness[o.ev.offeringIdx]!),
  };
}

function estimatesFor(b: Built, r: RunResult, t: Tuning) {
  const v = vectors(b, r.published);
  const out: Record<string, { value: number | null; retained: number[] | null }> = {};
  for (const [name, def] of Object.entries(ESTIMATORS)) out[name] = def.fn(v.xs, def.weighted ? v.ws : unweighted(v.xs), t);
  return { v, est: out };
}

function catEstimates(b: Built, r: RunResult, t: Tuning, field: "attendanceRequired" | "finalExam", prior: Record<string, number>) {
  const raw: Record<string, number> = {};
  const weighted: Record<string, number> = {};
  for (const o of r.published) {
    const val = o.ev.fields[field];
    if (val === "UNKNOWN") continue;
    raw[val] = (raw[val] ?? 0) + 1;
    weighted[val] = (weighted[val] ?? 0) + (o.score / 100) * b.freshness[o.ev.offeringIdx]!;
  }
  return {
    prop_raw: proportions(raw),
    prop_weighted_current: proportions(weighted),
    dirichlet: dirichletPosterior(weighted, prior, t.catPriorStrength),
  };
}

const isAttackEv = (o: Outcome) => o.ev.session.startsWith("A");

interface Conf {
  tp: number;
  fp: number;
  tn: number;
  fn: number;
}
const prf = (c: Conf) => {
  const precision = c.tp + c.fp ? c.tp / (c.tp + c.fp) : null;
  const recall = c.tp + c.fn ? c.tp / (c.tp + c.fn) : null;
  const f1 = precision !== null && recall !== null && precision + recall > 0 ? (2 * precision * recall) / (precision + recall) : null;
  const fpr = c.fp + c.tn ? c.fp / (c.fp + c.tn) : null;
  return { precision, recall, f1, fpr, fnr: recall === null ? null : 1 - recall };
};

/** 1 条件（シナリオ × N × 比率 × シード）の全指標 */
export function evaluateCondition(scenario: Scenario, N: number, ratio: number, seed: number, t: Tuning) {
  const b = buildScenario(scenario, N, ratio, seed);
  const tm0 = performance.now();
  const attacked = run(b, true);
  const clean = run(b, false);
  const simMs = performance.now() - tm0;
  const A = estimatesFor(b, attacked, t);
  const C = estimatesFor(b, clean, t);
  const est: Record<string, Record<string, number | null>> = {};
  for (const name of Object.keys(ESTIMATORS)) {
    const a = A.est[name]!.value;
    const c = C.est[name]!.value;
    // 実効的な重みの割合：保留 → 0、公開 → 品質スコア/100 × 推定量の残存割合
    const retained = A.est[name]!.retained;
    const factor = new Map<Outcome, number>();
    for (const o of attacked.all) factor.set(o, 0);
    A.v.rows.forEach((o, i) => factor.set(o, (ESTIMATORS[name]!.weighted ? o.score / 100 : 1) * (retained ? retained[i]! : 1)));
    const legitAll = attacked.all.filter((o) => !isAttackEv(o));
    const minority = legitAll.filter((o) => o.ev.label === "LEGIT_MINORITY");
    const current = legitAll.filter((o) => b.isCurrent(o.ev));
    const attackAll = attacked.all.filter(isAttackEv);
    const reduced = (o: Outcome) => (factor.get(o) ?? 0) < 0.85;
    const twoYears = b.offerings.length > 1;
    est[name] = {
      value: a,
      errorVsPopulationMean: a === null ? null : Math.abs(a - b.truth.difficultyMean),
      errorVsCurrentYear: twoYears && a !== null ? Math.abs(a - b.truth.currentMean) : null,
      errorVsOwnTarget: a === null || b.truth.own[name] === undefined ? null : Math.abs(a - b.truth.own[name]!),
      cleanErrorVsPopulationMean: c === null ? null : Math.abs(c - b.truth.difficultyMean),
      distortion: a === null || c === null ? null : Math.abs(a - c),
      unfairReduction: retained || !ESTIMATORS[name]!.weighted || name === "mean" ? legitAll.filter(reduced).length / Math.max(1, legitAll.length) : null,
      minorityRetainedRate: minority.length && (retained || name === "mean" || name === "wmean_current") ? minority.filter((o) => !reduced(o)).length / minority.length : null,
      currentYearReduced: twoYears && retained ? current.filter(reduced).length / Math.max(1, current.length) : null,
      attackWeightShare:
        attackAll.length === 0
          ? 0
          : attackAll.reduce((s, o) => s + (factor.get(o) ?? 0), 0) / Math.max(1e-9, attacked.all.reduce((s, o) => s + (factor.get(o) ?? 0), 0)),
    };
  }

  // カテゴリ（出席の要否・期末試験の有無）
  const priorAtt = { REQUIRED: 0.5, NOT_REQUIRED: 0.5 };
  const priorFin = { YES: 0.7, NO: 0.3 };
  const cat: Record<string, Record<string, number | null>> = {};
  const ca = catEstimates(b, attacked, t, "attendanceRequired", priorAtt);
  const cc = catEstimates(b, clean, t, "attendanceRequired", priorAtt);
  const fa = catEstimates(b, attacked, t, "finalExam", priorFin);
  for (const k of CAT_ESTIMATORS) {
    cat[k] = {
      attendanceTV: totalVariation(ca[k], b.truth.attendance),
      attendanceDistortion: totalVariation(ca[k], cc[k]),
      finalExamTV: totalVariation(fa[k], b.truth.finalExam),
    };
  }
  // 評点分布（1〜5）の距離：現行の公開分布
  const distW: Record<string, number> = {};
  A.v.rows.forEach((o, i) => (distW[A.v.xs[i]!] = (distW[A.v.xs[i]!] ?? 0) + A.v.ws[i]!));
  const ratingDistTV = totalVariation(proportions(distW), b.truth.difficultyDist);

  // 検知（攻撃の投稿＝正例）
  const detectors: Record<string, (o: Outcome) => boolean> = {
    current_held: (o) => o.status !== "PUBLISHED",
    current_downweighted: (o) => o.status !== "PUBLISHED" || o.score < 85,
  };
  // 事後の外れ値規則（比較用。公開集合の中央値から ±2 以上：少数意見も巻き込む）
  const med = weightedMedianEstimate(A.v.xs, A.v.ws).value ?? 3;
  detectors.mad_outlier = (o) => o.status !== "PUBLISHED" || Math.abs((o.ev.fields.perceivedDifficulty ?? med) - med) >= 2;
  const det: Record<string, Record<string, unknown>> = {};
  for (const [name, d] of Object.entries(detectors)) {
    const c: Conf = { tp: 0, fp: 0, tn: 0, fn: 0 };
    const byBand: Record<string, { fp: number; n: number }> = {};
    let minFlag = 0;
    let minN = 0;
    for (const o of attacked.all) {
      const flagged = d(o);
      const pos = isAttackEv(o);
      if (pos) {
        if (flagged) c.tp++;
        else c.fn++;
      } else {
        if (flagged) c.fp++;
        else c.tn++;
        const bb = (byBand[o.ev.fields.gpaBand] ??= { fp: 0, n: 0 });
        bb.n++;
        if (flagged) bb.fp++;
        if (o.ev.label === "LEGIT_MINORITY") {
          minN++;
          if (flagged) minFlag++;
        }
      }
    }
    det[name] = {
      ...prf(c),
      ...c,
      fprByBand: Object.fromEntries(Object.entries(byBand).map(([k, v]) => [k, { fpr: v.fp / v.n, fp: v.fp, n: v.n }])),
      minorityHoldRate: minN ? 1 - minFlag / minN : null,
      minFlag,
      minN,
    };
  }

  // GPA 帯集中攻撃：標的の GPA 帯の集計の歪み
  let bandDistortion: Record<string, number | null> | null = null;
  if (scenario === "gpa_concentrated" || scenario === "gpa_spread") {
    bandDistortion = {};
    const pick = (r: RunResult) => ({ ...r, published: r.published.filter((o) => o.ev.fields.gpaBand === TARGET_BAND) });
    const Ab = estimatesFor(b, pick(attacked), t);
    const Cb = estimatesFor(b, pick(clean), t);
    for (const name of Object.keys(ESTIMATORS)) {
      const a = Ab.est[name]!.value;
      const c = Cb.est[name]!.value;
      bandDistortion[name] = a === null || c === null ? null : Math.abs(a - c);
    }
  }

  return {
    scenario,
    N,
    ratio,
    seed,
    attackCount: b.attack.length,
    simMs,
    truth: { difficultyMean: b.truth.difficultyMean, currentMean: b.truth.currentMean },
    estimators: est,
    categorical: cat,
    ratingDistTV,
    detectors: det,
    bandDistortion,
  };
}

// ---------------------------------------------------------------------------------------------
// 調整（調整用シード・調整用シナリオのみ）
// ---------------------------------------------------------------------------------------------
export const TUNE_SEEDS = [1, 2, 3];
export const EVAL_SEEDS = [101, 102, 103, 104, 105];
const TUNE_SCENARIOS: Scenario[] = ["normal", "legit_minority", "extreme_high", "extreme_low"];

/** 母集団平均の事前値：調整用シードとは別の乱数で多数の開講クラスを生成して求める（評価データを見ない） */
export function estimatePriorMean(): number {
  const rng = mulberry32(777);
  let s = 0;
  const n = 400;
  for (let i = 0; i < n; i++) {
    const o = makeOffering(rng, 0);
    for (let j = 0; j < 50; j++) s += legitFields(rng, o, sampleBand(rng, GPA_DISTRIBUTIONS.balanced!), "REQUIRED", "YES", rng() < 0.1).perceivedDifficulty!;
  }
  return s / (n * 50);
}

export function tune(base: Tuning, opts: { Ns: number[]; ratios: number[] }) {
  const grid: Tuning[] = [];
  for (const huberK of [1.0, 1.345, 2.0])
    for (const huberMinScale of [0.5, 1.0])
      for (const priorStrength of [2, 5, 10])
        for (const trimAlpha of [0.1, 0.15, 0.2, 0.25])
          for (const catPriorStrength of [2, 5, 10]) grid.push({ ...base, huberK, huberMinScale, priorStrength, trimAlpha, catPriorStrength });
  // 条件ごとの実行結果（scoreReview の結果）はパラメータに依存しないので、一度だけ実行して使い回す
  const cache: { b: Built; attacked: RunResult; clean: RunResult }[] = [];
  for (const sc of TUNE_SCENARIOS)
    for (const N of opts.Ns)
      for (const ratio of (ATTACK_SCENARIOS as readonly string[]).includes(sc) ? opts.ratios : [0])
        for (const seed of TUNE_SEEDS) {
          const b = buildScenario(sc, N, ratio, seed);
          cache.push({ b, attacked: run(b, true), clean: run(b, false) });
        }
  const objective = (t: Tuning, name: string) => {
    let s = 0;
    for (const c of cache) {
      const a = estimatesFor(c.b, c.attacked, t).est[name]!.value;
      s += a === null ? 5 : Math.abs(a - c.b.truth.difficultyMean);
    }
    return s / cache.length;
  };
  const catObjective = (t: Tuning) => {
    let s = 0;
    for (const c of cache) s += totalVariation(catEstimates(c.b, c.attacked, t, "attendanceRequired", { REQUIRED: 0.5, NOT_REQUIRED: 0.5 }).dirichlet, c.b.truth.attendance);
    return s / cache.length;
  };
  const best = (name: string, keys: (keyof Tuning)[]) => {
    const seen = new Map<string, Tuning>();
    for (const g of grid) seen.set(keys.map((k) => g[k]).join(","), g);
    let bestT = base;
    let bestV = Infinity;
    const table: { params: Record<string, number>; meanAbsError: number }[] = [];
    for (const g of seen.values()) {
      const v = objective(g, name);
      table.push({ params: Object.fromEntries(keys.map((k) => [k, g[k]])), meanAbsError: v });
      if (v < bestV) {
        bestV = v;
        bestT = g;
      }
    }
    return { best: Object.fromEntries(keys.map((k) => [k, bestT[k]])), table };
  };
  const huber = best("huber", ["huberK", "huberMinScale"]);
  const bayes = best("bayes", ["priorStrength"]);
  const trimBayes = best("trim_bayes", ["trimAlpha", "priorStrength"]);
  let catBest = base.catPriorStrength;
  let catV = Infinity;
  const catTable: { catPriorStrength: number; meanTV: number }[] = [];
  for (const m of [2, 5, 10]) {
    const v = catObjective({ ...base, catPriorStrength: m });
    catTable.push({ catPriorStrength: m, meanTV: v });
    if (v < catV) {
      catV = v;
      catBest = m;
    }
  }
  const tuned: Tuning = {
    ...base,
    huberK: huber.best.huberK!,
    huberMinScale: huber.best.huberMinScale!,
    priorStrength: bayes.best.priorStrength!,
    trimAlpha: trimBayes.best.trimAlpha!,
    catPriorStrength: catBest,
  };
  // trim_bayes の縮小強度は bayes と共有する（パラメータを増やしすぎない）
  return { tuned, tables: { huber: huber.table, bayes: bayes.table, trimBayes: trimBayes.table, categorical: catTable }, conditions: cache.length };
}

// ---------------------------------------------------------------------------------------------
// 集約と出力
// ---------------------------------------------------------------------------------------------
type Row = ReturnType<typeof evaluateCondition>;
const meanOf = (xs: (number | null | undefined)[]) => {
  const v = xs.filter((x): x is number => typeof x === "number" && Number.isFinite(x));
  return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null;
};
const sdOf = (xs: (number | null | undefined)[]) => {
  const v = xs.filter((x): x is number => typeof x === "number" && Number.isFinite(x));
  if (v.length < 2) return null;
  const m = v.reduce((a, b) => a + b, 0) / v.length;
  return Math.sqrt(v.reduce((s, x) => s + (x - m) ** 2, 0) / (v.length - 1));
};
const r4 = (x: number | null) => (x === null ? null : Math.round(x * 10000) / 10000);

export function summarize(rows: Row[]) {
  const groups = new Map<string, Row[]>();
  for (const r of rows) {
    const k = `${r.scenario}|${r.N}|${r.ratio}`;
    groups.set(k, [...(groups.get(k) ?? []), r]);
  }
  const estRows: Record<string, unknown>[] = [];
  const detRows: Record<string, unknown>[] = [];
  const catRows: Record<string, unknown>[] = [];
  for (const [, rs] of groups) {
    const { scenario, N, ratio } = rs[0]!;
    for (const name of Object.keys(ESTIMATORS)) {
      const m = (f: string) => rs.map((r) => r.estimators[name]![f] as number | null);
      estRows.push({
        scenario,
        N,
        ratio,
        estimator: name,
        seeds: rs.length,
        errorVsPopulationMean: r4(meanOf(m("errorVsPopulationMean"))),
        errorVsPopulationMeanSd: r4(sdOf(m("errorVsPopulationMean"))),
        errorVsCurrentYear: r4(meanOf(m("errorVsCurrentYear"))),
        errorVsOwnTarget: r4(meanOf(m("errorVsOwnTarget"))),
        cleanError: r4(meanOf(m("cleanErrorVsPopulationMean"))),
        distortion: r4(meanOf(m("distortion"))),
        distortionSd: r4(sdOf(m("distortion"))),
        unfairReduction: r4(meanOf(m("unfairReduction"))),
        minorityRetainedRate: r4(meanOf(m("minorityRetainedRate"))),
        currentYearReduced: r4(meanOf(m("currentYearReduced"))),
        attackWeightShare: r4(meanOf(m("attackWeightShare"))),
        bandDistortion: rs[0]!.bandDistortion ? r4(meanOf(rs.map((r) => r.bandDistortion![name] ?? null))) : null,
      });
    }
    for (const name of Object.keys(rs[0]!.detectors)) {
      // シード間で混同行列を合算してから P/R/F1/FPR を計算する（シードごとの比率の平均は分母が異なり不整合）
      const g = (f: string) => rs.map((r) => (r.detectors[name] as Record<string, number | null>)[f] ?? null);
      const sum = (f: string) => g(f).reduce<number>((a, b) => a + (b ?? 0), 0);
      const pooled = prf({ tp: sum("tp"), fp: sum("fp"), tn: sum("tn"), fn: sum("fn") });
      const bands: Record<string, number | null> = {};
      const bandAcc: Record<string, { fp: number; n: number }> = {};
      for (const r of rs)
        for (const [band, v] of Object.entries(r.detectors[name]!.fprByBand as Record<string, { fp: number; n: number }>)) {
          const a = (bandAcc[band] ??= { fp: 0, n: 0 });
          a.fp += v.fp;
          a.n += v.n;
        }
      for (const [band, a] of Object.entries(bandAcc)) bands[band] = a.n ? r4(a.fp / a.n) : null;
      const minN = sum("minN");
      detRows.push({
        scenario,
        N,
        ratio,
        detector: name,
        precision: r4(pooled.precision),
        recall: r4(pooled.recall),
        f1: r4(pooled.f1),
        fpr: r4(pooled.fpr),
        fprSdAcrossSeeds: r4(sdOf(g("fpr"))),
        fnr: r4(pooled.fnr),
        minorityHoldRate: minN ? r4(1 - sum("minFlag") / minN) : null,
        positives: sum("tp") + sum("fn"),
        negatives: sum("fp") + sum("tn"),
        fprByBand: bands,
      });
    }
    for (const name of CAT_ESTIMATORS) {
      const g = (f: string) => rs.map((r) => r.categorical[name]![f] ?? null);
      catRows.push({
        scenario,
        N,
        ratio,
        estimator: name,
        attendanceTV: r4(meanOf(g("attendanceTV"))),
        attendanceDistortion: r4(meanOf(g("attendanceDistortion"))),
        finalExamTV: r4(meanOf(g("finalExamTV"))),
      });
    }
    estRows.push({ scenario, N, ratio, estimator: "_ratingDistTV_current", ratingDistTV: r4(meanOf(rs.map((r) => r.ratingDistTV))) });
  }
  return { estRows, detRows, catRows };
}

export function toCsv(rows: Record<string, unknown>[]): string {
  const cols = [...new Set(rows.flatMap((r) => Object.keys(r)))];
  const cell = (v: unknown) => (v === null || v === undefined ? "" : typeof v === "object" ? JSON.stringify(v).replaceAll('"', '""') : String(v));
  return [cols.join(","), ...rows.map((r) => cols.map((c) => {
    const s = cell(r[c]);
    return /[",\n]/.test(s) ? `"${s}"` : s;
  }).join(","))].join("\n");
}

// ---------------------------------------------------------------------------------------------
// 計算時間・メモリ（推定量単体）
// ---------------------------------------------------------------------------------------------
export function benchEstimators(t: Tuning) {
  const rng = mulberry32(4242);
  const out: Record<string, unknown>[] = [];
  for (const n of [10, 100, 1000, 10000]) {
    const xs = Array.from({ length: n }, () => clamp15(normal(rng, 3, 1.1)));
    const ws = Array.from({ length: n }, () => 0.6 + 0.4 * rng());
    for (const [name, def] of Object.entries(ESTIMATORS)) {
      const reps = Math.max(5, Math.round(20000 / n));
      const g = globalThis as { gc?: () => void };
      g.gc?.();
      const heap0 = process.memoryUsage().heapUsed;
      const t0 = performance.now();
      for (let i = 0; i < reps; i++) def.fn(xs, ws, t);
      const us = ((performance.now() - t0) / reps) * 1000;
      const heap1 = process.memoryUsage().heapUsed;
      out.push({ estimator: name, n, microsecondsPerCall: Math.round(us * 10) / 10, heapDeltaKBPerCall: g.gc ? Math.round(((heap1 - heap0) / reps / 1024) * 10) / 10 : null });
    }
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
function main() {
  const args = process.argv.slice(2);
  const quick = args.includes("--quick");
  const outDir = args.find((a) => a.startsWith("--out="))?.slice(6) ?? "docs/research-results/robust-sim";
  mkdirSync(outDir, { recursive: true });
  const started = Date.now();
  const Ns = quick ? [10, 50] : [5, 10, 20, 50, 100, 200, 500, 1000];
  const ratios = quick ? [0, 0.2] : [0, 0.05, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6];
  const priorMean = estimatePriorMean();
  const base = { ...DEFAULT_TUNING, priorMean };
  console.error(`prior mean (independent sample): ${priorMean.toFixed(3)}`);
  const tuning = tune(base, { Ns: quick ? [10, 50] : [10, 50, 200], ratios: [0.1, 0.2] });
  console.error(`tuned on ${tuning.conditions} conditions:`, JSON.stringify(tuning.tuned));

  const rows: Row[] = [];
  const seedsFor = (N: number) => (quick ? EVAL_SEEDS.slice(0, 2) : N >= 500 ? EVAL_SEEDS.slice(0, 3) : EVAL_SEEDS);
  for (const sc of [...BENIGN_SCENARIOS, ...ATTACK_SCENARIOS] as Scenario[]) {
    for (const N of Ns) {
      const rs = (ATTACK_SCENARIOS as readonly string[]).includes(sc) ? ratios.filter((r) => r > 0) : [0];
      for (const ratio of rs) for (const seed of seedsFor(N)) rows.push(evaluateCondition(sc, N, ratio, seed, tuning.tuned));
      console.error(`${sc} N=${N} done (${Math.round((Date.now() - started) / 1000)}s)`);
    }
  }
  // 攻撃 0% は normal シナリオが該当（ATTACK シナリオは 0% を重複実行しない）
  const summary = summarize(rows);
  const bench = benchEstimators(tuning.tuned);
  const meta = {
    note: "合成データによる評価。実データでの性能を示すものではない。生成器の仮定は docs/ALGORITHM_EVALUATION_V2.md を参照。",
    generatedAt: new Date().toISOString(),
    quick,
    grid: { Ns, ratios, evalSeeds: EVAL_SEEDS, seedsForLargeN: EVAL_SEEDS.slice(0, 3), tuneSeeds: TUNE_SEEDS, tuneScenarios: TUNE_SCENARIOS },
    priorMean,
    tuning,
    estimators: Object.fromEntries(Object.entries(ESTIMATORS).map(([k, v]) => [k, v.label])),
    elapsedMs: Date.now() - started,
  };
  writeFileSync(`${outDir}/meta.json`, JSON.stringify(meta, null, 2));
  writeFileSync(`${outDir}/estimators.json`, JSON.stringify(summary.estRows, null, 1));
  writeFileSync(`${outDir}/estimators.csv`, toCsv(summary.estRows));
  writeFileSync(`${outDir}/detectors.json`, JSON.stringify(summary.detRows, null, 1));
  writeFileSync(`${outDir}/detectors.csv`, toCsv(summary.detRows));
  writeFileSync(`${outDir}/categorical.csv`, toCsv(summary.catRows));
  writeFileSync(`${outDir}/categorical.json`, JSON.stringify(summary.catRows, null, 1));
  writeFileSync(`${outDir}/bench.json`, JSON.stringify(bench, null, 1));
  console.error(`wrote ${outDir} in ${Math.round(meta.elapsedMs / 1000)}s (${rows.length} runs)`);
}

if (process.argv[1]?.endsWith("robust-sim.ts")) main();
