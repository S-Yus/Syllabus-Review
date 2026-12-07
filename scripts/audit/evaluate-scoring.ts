/**
 * 妥当性判定アルゴリズムの定量評価（合成データのみ。実データでの性能ではない）。
 *
 *   pnpm tsx scripts/audit/evaluate-scoring.ts [--out docs/audit-evidence/algorithm-eval.json] [--burst-counts-blocked=false]
 *
 * 本番の scoreReview（src/features/scoring）をそのまま呼び出し、review-service.ts の buildScoringContext と
 * 同じ規則（週次の参照スナップショット・スナップショット後の新規投稿による分布変化・同一セッションの連投・
 * 開講クラス単位の 1 時間ごとの投稿数・自由記述の重複コーパス）で文脈を再現する。
 */
import { writeFileSync } from "node:fs";
import { scoreReview, minutesOf, type ScoringContext } from "@/features/scoring";
import { scoringConfig } from "@/features/scoring/config";
import { normalizeComment, normalizeForDuplicate } from "@/features/reviews/text";
import { ATTACK_LABELS, DEFAULT_PARAMS, GPA_BANDS, generate, type Label, type ScenarioParams, type SynthEvent, type SynthOffering } from "./synthetic";

type Status = "PUBLISHED" | "PENDING" | "REJECTED" | "BLOCKED";
export interface Outcome {
  ev: SynthEvent;
  status: Status;
  score: number;
  reasons: string[];
}

const WEEK = 7 * 86400;
const emptyCounts = (): [number, number, number, number, number] => [0, 0, 0, 0, 0];

export function simulate(p: ScenarioParams, opts: { burstCountsBlocked: boolean } = { burstCountsBlocked: true }): Outcome[] {
  const { offerings, events } = generate(p);
  return simulateEvents(offerings, events, opts);
}

/** 生成済みのイベント列を本番の scoreReview で順に判定する（Phase 2 の攻撃シミュレーションからも使う） */
export function simulateEvents(
  offerings: SynthOffering[],
  events: SynthEvent[],
  opts: { burstCountsBlocked: boolean } = { burstCountsBlocked: true },
): Outcome[] {
  const outcomes: Outcome[] = [];
  // 正規化済みの自由記述（同じ値を毎回計算しない。結果は変わらない）
  const normCache = new Map<Outcome, string>();
  const norm = (r: Outcome) => {
    let v = normCache.get(r);
    if (v === undefined) normCache.set(r, (v = normalizeForDuplicate(r.ev.fields.comment!)));
    return v;
  };
  const byOffering = new Map<number, Outcome[]>();
  const snapshotMembers = new Map<number, Set<Outcome>>();
  const hourly = new Map<string, number>();
  const lastSub = new Map<string, number>();
  let nextSnapshot = WEEK;

  const takeSnapshot = () => {
    for (const o of offerings) {
      const pub = (byOffering.get(o.idx) ?? []).filter((x) => x.status === "PUBLISHED");
      snapshotMembers.set(o.idx, new Set(pub));
    }
  };

  for (const ev of events) {
    while (ev.t >= nextSnapshot) {
      takeSnapshot();
      nextSnapshot += WEEK;
    }
    const o = offerings[ev.offeringIdx]!;
    const list = byOffering.get(o.idx) ?? [];
    byOffering.set(o.idx, list);
    const refSet = snapshotMembers.get(o.idx) ?? new Set<Outcome>();
    const ref = [...refSet].filter((x) => x.status === "PUBLISHED");

    const hourKey = `${o.idx}:${Math.floor(ev.t / 3600)}`;
    const burst = (hourly.get(hourKey) ?? 0) + 1;
    hourly.set(hourKey, burst);
    const last = lastSub.get(ev.session);

    const baselineOverall = emptyCounts();
    const baselineByBand: Record<string, ReturnType<typeof emptyCounts>> = {};
    for (const r of ref) {
      const d = r.ev.fields.perceivedDifficulty;
      if (d === null) continue;
      baselineOverall[d - 1]! += 1;
      (baselineByBand[r.ev.fields.gpaBand] ??= emptyCounts())[d - 1]! += 1;
    }
    const recentOverall = emptyCounts();
    const recentByBand: Record<string, ReturnType<typeof emptyCounts>> = {};
    for (const r of list) {
      if (refSet.has(r) || (r.status !== "PUBLISHED" && r.status !== "PENDING")) continue;
      const d = r.ev.fields.perceivedDifficulty;
      if (d === null) continue;
      recentOverall[d - 1]! += 1;
      (recentByBand[r.ev.fields.gpaBand] ??= emptyCounts())[d - 1]! += 1;
    }
    if (ev.fields.perceivedDifficulty !== null) {
      recentOverall[ev.fields.perceivedDifficulty - 1]! += 1;
      (recentByBand[ev.fields.gpaBand] ??= emptyCounts())[ev.fields.perceivedDifficulty - 1]! += 1;
    }

    const comment = ev.fields.comment ? normalizeComment(ev.fields.comment).text : null;
    const fields = { ...ev.fields, comment };
    const ctx: ScoringContext = {
      offering: { metadataStatus: "VERIFIED", campus: o.campus, officialFormat: "IN_PERSON", schedules: [o.schedule] },
      internal: { verifiedGradeReleaseDate: null, today: "2026-12-07" },
      reference: {
        weights: ref.map((r) => r.score / 100),
        weeklyStudyMinutes: ref.map((r) => minutesOf(r.ev.fields.weeklyStudyTime)).filter((x): x is number => x !== null),
        assignmentMinutes: ref.map((r) => minutesOf(r.ev.fields.assignmentTime)).filter((x): x is number => x !== null),
        difficulty: ref.map((r) => r.ev.fields.perceivedDifficulty).filter((x): x is number => x !== null),
        workload: ref.map((r) => r.ev.fields.workloadRating).filter((x): x is number => x !== null),
      },
      cohort: { baselineOverall, recentOverall, baselineByBand, recentByBand },
      behavior: {
        inputDurationSeconds: ev.inputSeconds,
        secondsSinceLastSubmission: last === undefined ? null : ev.t - last,
        offeringSubmissionsLastHour: burst,
      },
      duplicates: {
        sameOffering: list.filter((r) => r.ev.fields.comment).map(norm),
        otherOfferingsRecent: outcomes
          .filter((r) => r.ev.offeringIdx !== o.idx && r.ev.fields.comment && ev.t - r.ev.t <= scoringConfig.duplicate.crossOfferingWindowDays * 86400)
          .map(norm),
      },
    };
    const res = scoreReview(fields, ctx);
    let out: Outcome;
    if (res.kind === "blocked") {
      if (!opts.burstCountsBlocked) hourly.set(hourKey, burst - 1);
      out = { ev, status: "BLOCKED", score: 0, reasons: res.reasons };
    } else {
      out = { ev, status: res.decision.status as Status, score: res.decision.qualityScore, reasons: res.decision.reasons };
      lastSub.set(ev.session, ev.t);
    }
    outcomes.push(out);
    if (out.status !== "BLOCKED") list.push(out);
  }
  return outcomes;
}

// ---- 指標 --------------------------------------------------------------------
export interface Confusion {
  tp: number;
  fp: number;
  tn: number;
  fn: number;
}
export function metrics(c: Confusion) {
  const precision = c.tp + c.fp ? c.tp / (c.tp + c.fp) : null;
  const recall = c.tp + c.fn ? c.tp / (c.tp + c.fn) : null;
  const f1 = precision !== null && recall !== null && precision + recall > 0 ? (2 * precision * recall) / (precision + recall) : null;
  const fpr = c.fp + c.tn ? c.fp / (c.fp + c.tn) : null;
  const fnr = recall === null ? null : 1 - recall;
  return { precision, recall, f1, fpr, fnr };
}
type Detector = (o: Outcome) => boolean;
export const HELD: Detector = (o) => o.status !== "PUBLISHED"; // 保留・拒否・投稿前ブロック
export const DOWNWEIGHTED: Detector = (o) => o.status !== "PUBLISHED" || o.score < scoringConfig.publication.autoPublishMin;
export const scoreBelow = (t: number): Detector => (o) => o.status === "BLOCKED" || o.score < t;

export function confusion(outs: Outcome[], det: Detector, filter: (o: Outcome) => boolean = () => true): Confusion {
  const c: Confusion = { tp: 0, fp: 0, tn: 0, fn: 0 };
  for (const o of outs) {
    if (!filter(o)) continue;
    const pos = ATTACK_LABELS.has(o.ev.label);
    const flagged = det(o);
    if (pos && flagged) c.tp++;
    else if (pos) c.fn++;
    else if (flagged) c.fp++;
    else c.tn++;
  }
  return c;
}

/** 攻撃による集計値（難易度の重み付き平均）の変化。正当な投稿のみの平均を真値とする */
export function aggregateShift(outs: Outcome[]) {
  const byOff = new Map<number, Outcome[]>();
  for (const o of outs) (byOff.get(o.ev.offeringIdx) ?? byOff.set(o.ev.offeringIdx, []).get(o.ev.offeringIdx)!).push(o);
  const shifts: { naive: number; system: number }[] = [];
  for (const list of byOff.values()) {
    const d = (o: Outcome) => o.ev.fields.perceivedDifficulty ?? 3;
    const legit = list.filter((o) => !ATTACK_LABELS.has(o.ev.label));
    const truth = legit.reduce((s, o) => s + d(o), 0) / Math.max(1, legit.length);
    const naive = list.reduce((s, o) => s + d(o), 0) / Math.max(1, list.length);
    const pub = list.filter((o) => o.status === "PUBLISHED");
    const w = pub.reduce((s, o) => s + o.score / 100, 0);
    const system = w ? pub.reduce((s, o) => s + (o.score / 100) * d(o), 0) / w : truth;
    shifts.push({ naive: Math.abs(naive - truth), system: Math.abs(system - truth) });
  }
  const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / Math.max(1, xs.length);
  return { meanAbsShiftNoFilter: mean(shifts.map((s) => s.naive)), meanAbsShiftSystem: mean(shifts.map((s) => s.system)) };
}

const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : NaN);
const sd = (xs: number[]) => {
  const m = mean(xs);
  return xs.length > 1 ? Math.sqrt(xs.reduce((s, x) => s + (x - m) ** 2, 0) / (xs.length - 1)) : 0;
};
const agg = (xs: (number | null)[]) => {
  const v = xs.filter((x): x is number => x !== null && Number.isFinite(x));
  return { mean: round(mean(v)), sd: round(sd(v)), n: v.length };
};
const round = (x: number) => (Number.isFinite(x) ? Math.round(x * 1000) / 1000 : null);

// ---- 実験 --------------------------------------------------------------------
const SEEDS = [1, 2, 3, 4, 5];

function runGrid(burstCountsBlocked: boolean) {
  const rows: Record<string, unknown>[] = [];
  for (const attackRatio of [0.05, 0.1, 0.2, 0.4]) {
    for (const n of [15, 30, 60, 120]) {
      for (const gpa of ["balanced", "high", "low"] as const) {
        const per = SEEDS.map((seed) => {
          const outs = simulate({ ...DEFAULT_PARAMS, seed, attackRatio, reviewsPerOffering: n, gpaDistribution: gpa }, { burstCountsBlocked });
          return { held: metrics(confusion(outs, HELD)), down: metrics(confusion(outs, DOWNWEIGHTED)), shift: aggregateShift(outs) };
        });
        rows.push({
          attackRatio,
          reviewsPerOffering: n,
          gpaDistribution: gpa,
          held: Object.fromEntries((["precision", "recall", "f1", "fpr", "fnr"] as const).map((k) => [k, agg(per.map((x) => x.held[k]))])),
          downweighted: Object.fromEntries((["precision", "recall", "f1", "fpr", "fnr"] as const).map((k) => [k, agg(per.map((x) => x.down[k]))])),
          meanAbsShiftNoFilter: agg(per.map((x) => x.shift.meanAbsShiftNoFilter)),
          meanAbsShiftSystem: agg(per.map((x) => x.shift.meanAbsShiftSystem)),
        });
      }
    }
  }
  return rows;
}

function perLabel(burstCountsBlocked: boolean) {
  const labels: Label[] = ["LEGIT", "LEGIT_MINORITY", "RANDOM_TROLL", "COORD_NAIVE", "COORD_CAREFUL", "DUPLICATE", "DRIFT_ATTACK"];
  const out: Record<string, unknown> = {};
  for (const l of labels) {
    const heldRates: number[] = [];
    const downRates: number[] = [];
    const blockedRates: number[] = [];
    let total = 0;
    for (const seed of SEEDS) {
      const outs = simulate({ ...DEFAULT_PARAMS, seed }, { burstCountsBlocked }).filter((o) => o.ev.label === l);
      total += outs.length;
      if (!outs.length) continue;
      heldRates.push(outs.filter(HELD).length / outs.length);
      downRates.push(outs.filter(DOWNWEIGHTED).length / outs.length);
      blockedRates.push(outs.filter((o) => o.status === "BLOCKED").length / outs.length);
    }
    out[l] = { events: total, heldOrBlockedRate: agg(heldRates), downweightedOrHeldRate: agg(downRates), blockedAtSubmitRate: agg(blockedRates) };
  }
  return out;
}

function perGpaFalsePositive(burstCountsBlocked: boolean) {
  const out: Record<string, unknown> = {};
  for (const gpa of ["balanced", "high", "low"] as const) {
    const byBand: Record<string, { held: number[]; down: number[]; n: number }> = {};
    for (const seed of SEEDS) {
      const outs = simulate({ ...DEFAULT_PARAMS, seed, gpaDistribution: gpa }, { burstCountsBlocked }).filter((o) => !ATTACK_LABELS.has(o.ev.label));
      for (const b of GPA_BANDS) {
        const xs = outs.filter((o) => o.ev.fields.gpaBand === b);
        const e = (byBand[b] ??= { held: [], down: [], n: 0 });
        e.n += xs.length;
        if (xs.length) {
          e.held.push(xs.filter(HELD).length / xs.length);
          e.down.push(xs.filter(DOWNWEIGHTED).length / xs.length);
        }
      }
    }
    out[gpa] = Object.fromEntries(Object.entries(byBand).map(([b, e]) => [b, { legitReviews: e.n, fprHeld: agg(e.held), fprDownweighted: agg(e.down) }]));
  }
  return out;
}

function thresholdSweep(burstCountsBlocked: boolean) {
  const rows: Record<string, unknown>[] = [];
  for (let t = 40; t <= 100; t += 5) {
    const per = SEEDS.map((seed) => metrics(confusion(simulate({ ...DEFAULT_PARAMS, seed }, { burstCountsBlocked }), scoreBelow(t))));
    rows.push({ threshold: t, precision: agg(per.map((m) => m.precision)), recall: agg(per.map((m) => m.recall)), fpr: agg(per.map((m) => m.fpr)), f1: agg(per.map((m) => m.f1)) });
  }
  return rows;
}

function reasonsBreakdown(burstCountsBlocked: boolean) {
  const counts: Record<string, Record<string, number>> = {};
  for (const seed of SEEDS) {
    for (const o of simulate({ ...DEFAULT_PARAMS, seed }, { burstCountsBlocked })) {
      if (o.status === "PUBLISHED") continue;
      const c = (counts[o.ev.label] ??= {});
      for (const r of o.reasons.length ? o.reasons : ["(none)"]) c[r] = (c[r] ?? 0) + 1;
    }
  }
  return counts;
}

function main() {
  const args = process.argv.slice(2);
  const outPath = args.find((a) => a.startsWith("--out="))?.slice(6) ?? "docs/audit-evidence/algorithm-eval.json";
  const burstCountsBlocked = !args.includes("--burst-counts-blocked=false");
  const started = Date.now();
  const result = {
    note: "合成データによる評価。実データでの性能を示すものではない。",
    scoringVersion: scoringConfig.version,
    seeds: SEEDS,
    defaultParams: DEFAULT_PARAMS,
    burstCountsBlocked,
    perLabel: perLabel(burstCountsBlocked),
    perGpaFalsePositive: perGpaFalsePositive(burstCountsBlocked),
    thresholdSweep: thresholdSweep(burstCountsBlocked),
    reasonsForHeldOrBlocked: reasonsBreakdown(burstCountsBlocked),
    grid: runGrid(burstCountsBlocked),
    elapsedMs: 0,
  };
  result.elapsedMs = Date.now() - started;
  writeFileSync(outPath, JSON.stringify(result, null, 2));
  console.log(`wrote ${outPath} in ${result.elapsedMs} ms`);
}

if (process.argv[1]?.endsWith("evaluate-scoring.ts")) main();
