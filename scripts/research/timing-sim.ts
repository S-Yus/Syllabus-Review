/**
 * Phase 2D：認証時刻と投稿の書き込み時刻の相関による結び付け（ANON-04）のシミュレーション。
 *
 *   pnpm tsx scripts/research/timing-sim.ts [--out=docs/research-results/timing-sim]
 *
 * 攻撃者（データベース管理者＋メール送信記録を持つ運営者）は、
 *   - 全ての認証の時刻（メール送信事業者の記録）
 *   - 全ての投稿の書き込み時刻（WAL のコミット時刻・xmin の順序。一括書き込みならその時刻だけ）
 *   - 各方式の規則と、認証から投稿までの遅れの分布
 * を知っているとする。投稿ごとに尤度が最大の認証を選び、それが本当の認証である割合（結び付けの成功率）を測る。
 * 遅延だけで匿名性が保証されるわけではない：書き込みを遅らせても、リクエストの到着時刻を観測できる者
 * （リバースプロキシ・実行中のサーバー）には効果がない。ここで測るのは保存データ（DB・WAL・バックアップ）からの結び付け。
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { mulberry32, normal, type Rng } from "../audit/synthetic";

const MIN = 60;
const HOUR = 3600;
const DAY = 86400;
const LATER_WINDOW = 7 * DAY;

export interface Approach {
  name: string;
  kind: "A" | "B" | "C" | "D" | "E";
  intervalS?: number;
  minCount?: number;
  minAgeS?: number;
  maxAgeS?: number;
}
export const APPROACHES: Approach[] = [
  { name: "A 即時書き込み（現行）", kind: "A" },
  { name: "B 一定間隔 1 時間", kind: "B", intervalS: HOUR },
  { name: "B 一定間隔 6 時間", kind: "B", intervalS: 6 * HOUR },
  { name: "B 一定間隔 24 時間", kind: "B", intervalS: DAY },
  { name: "C 最小件数 5", kind: "C", minCount: 5 },
  { name: "C 最小件数 10", kind: "C", minCount: 10 },
  { name: "D 5 件かつ 1 時間以上・最長 24 時間", kind: "D", minCount: 5, minAgeS: HOUR, maxAgeS: DAY },
  { name: "D 10 件かつ 6 時間以上・最長 72 時間", kind: "D", minCount: 10, minAgeS: 6 * HOUR, maxAgeS: 3 * DAY },
  { name: "E 認証と投稿の分離（学期初めに資格情報）", kind: "E" },
];

// 認証から最初の投稿までの遅れ：75% は直後（中央値 6 分の対数正規）、25% は 7 日以内のいつか
const P_IMMEDIATE = 0.75;
const MU = Math.log(6 * MIN);
const SIGMA = 0.8;
function sampleDelay(rng: Rng): number {
  return rng() < P_IMMEDIATE ? Math.exp(normal(rng, MU, SIGMA)) : rng() * LATER_WINDOW;
}
function lognormCdf(x: number): number {
  if (x <= 0) return 0;
  const z = (Math.log(x) - MU) / (SIGMA * Math.SQRT2);
  return 0.5 * (1 + erf(z));
}
function lognormPdf(x: number): number {
  if (x <= 0) return 0;
  return Math.exp(-((Math.log(x) - MU) ** 2) / (2 * SIGMA * SIGMA)) / (x * SIGMA * Math.sqrt(2 * Math.PI));
}
function erf(x: number): number {
  // Abramowitz–Stegun 7.1.26
  const t = 1 / (1 + 0.3275911 * Math.abs(x));
  const y = 1 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x);
  return x >= 0 ? y : -y;
}
/** 遅れ d の確率密度（混合分布） */
const delayPdf = (d: number) => (d < 0 ? 0 : P_IMMEDIATE * lognormPdf(d) + (1 - P_IMMEDIATE) * (d <= LATER_WINDOW ? 1 / LATER_WINDOW : 0));
/** 遅れが [lo, hi] に入る確率 */
const delayProb = (lo: number, hi: number) => {
  const a = Math.max(0, lo);
  const b = Math.max(0, hi);
  if (b <= a) return 0;
  const uni = Math.max(0, Math.min(b, LATER_WINDOW) - Math.min(a, LATER_WINDOW)) / LATER_WINDOW;
  return P_IMMEDIATE * (lognormCdf(b) - lognormCdf(a)) + (1 - P_IMMEDIATE) * uni;
};

interface Post {
  auth: number; // 認証のインデックス
  submit: number;
  write: number;
  /** 攻撃者が知る「投稿された可能性のある区間」（一括書き込みでは前回の書き込み〜今回） */
  lo: number;
  hi: number;
}

export function simulate(authsPerDay: number, approach: Approach, seed: number, days = 60) {
  const rng = mulberry32(seed * 7919 + Math.round(authsPerDay * 13));
  const T = days * DAY;
  // 認証：E は学期初め 14 日に集中、他は期間を通じてポアソン到着
  const auths: number[] = [];
  if (approach.kind === "E") {
    const n = Math.round(authsPerDay * days * 0.5); // 学期ごとに 1 回で済むため延べ認証は少ない
    for (let i = 0; i < n; i++) auths.push(rng() * 14 * DAY);
  } else {
    let t = 0;
    for (;;) {
      t += (-Math.log(1 - rng()) / authsPerDay) * DAY;
      if (t >= T) break;
      auths.push(t);
    }
  }
  auths.sort((a, b) => a - b);
  const posts: Post[] = [];
  auths.forEach((a, i) => {
    const r = rng();
    const k = r < 0.3 ? 0 : r < 0.7 ? 1 : r < 0.9 ? 2 : 3;
    let s = approach.kind === "E" ? a + rng() * (T - a) : a + sampleDelay(rng);
    for (let j = 0; j < k; j++) {
      if (j > 0) s += Math.exp(normal(rng, Math.log(4 * MIN), 0.6));
      if (s < T) posts.push({ auth: i, submit: s, write: s, lo: s, hi: s });
    }
  });
  posts.sort((x, y) => x.submit - y.submit);

  // 書き込み時刻の決定
  if (approach.kind === "B") {
    const I = approach.intervalS!;
    for (const p of posts) {
      p.write = Math.ceil(p.submit / I) * I;
      p.lo = p.write - I;
      p.hi = p.write;
    }
  } else if (approach.kind === "C" || approach.kind === "D") {
    let pending: Post[] = [];
    let lastFlush = 0;
    const flush = (t: number) => {
      for (const p of pending) {
        p.write = t;
        p.lo = lastFlush;
        p.hi = t;
      }
      pending = [];
      lastFlush = t;
    };
    const due = (t: number) => {
      if (pending.length === 0) return false;
      const age = t - pending[0]!.submit;
      if (approach.kind === "C") return pending.length >= approach.minCount!;
      return (pending.length >= approach.minCount! && age >= approach.minAgeS!) || age >= approach.maxAgeS!;
    };
    let i = 0;
    // 1 分刻みの定期確認（worker の巡回）と投稿の到着で判定
    for (let t = 0; t <= T + 4 * DAY; t += MIN) {
      while (i < posts.length && posts[i]!.submit <= t) pending.push(posts[i++]!);
      if (due(t)) flush(t);
      if (i >= posts.length && pending.length === 0) break;
    }
    // C は件数に達しないまま期間が終わると書き込まれない（喪失の危険が続く）
    for (const p of pending) {
      p.write = Infinity;
      p.lo = lastFlush;
      p.hi = T + 4 * DAY;
    }
  }

  // 攻撃：各投稿について尤度最大の認証を選ぶ
  let correct = 0;
  let evaluated = 0;
  const anonSets: number[] = [];
  let lo = 0;
  for (const p of posts) {
    if (!Number.isFinite(p.write)) continue;
    evaluated++;
    if (approach.kind === "E") {
      // 投稿時刻は認証時刻と独立：それ以前の認証すべてが同程度にあり得る
      const prior = auths.filter((a) => a <= p.submit).length;
      anonSets.push(prior);
      if (rng() < 1 / Math.max(1, prior)) correct++;
      continue;
    }
    while (lo < auths.length && auths[lo]! < p.lo - LATER_WINDOW - DAY) lo++;
    let best = -1;
    let bestL = -1;
    let ties = 0;
    let sum = 0;
    let ent = 0;
    const ls: number[] = [];
    for (let j = lo; j < auths.length && auths[j]! <= p.hi; j++) {
      const a = auths[j]!;
      const L = p.lo === p.hi ? delayPdf(p.submit - a) : delayProb(p.lo - a, p.hi - a);
      ls.push(L);
      sum += L;
      if (L > bestL + 1e-15) {
        bestL = L;
        best = j;
        ties = 1;
      } else if (Math.abs(L - bestL) <= 1e-15) {
        ties++;
        if (rng() < 1 / ties) best = j;
      }
    }
    if (best === p.auth) correct++;
    for (const L of ls) if (L > 0 && sum > 0) ent -= (L / sum) * Math.log(L / sum);
    anonSets.push(Math.exp(ent));
  }
  const waits = posts.map((p) => p.write - p.submit).filter(Number.isFinite);
  const never = posts.filter((p) => !Number.isFinite(p.write)).length;
  const meanWait = waits.reduce((a, b) => a + b, 0) / Math.max(1, waits.length);
  const sorted = [...waits].sort((a, b) => a - b);
  const postsPerSecond = posts.length / T;
  const med = (xs: number[]) => {
    const s = [...xs].sort((a, b) => a - b);
    return s.length ? s[Math.floor(s.length / 2)]! : null;
  };
  return {
    authsPerDay,
    approach: approach.name,
    seed,
    auths: auths.length,
    posts: posts.length,
    linkageSuccess: evaluated ? correct / evaluated : null,
    medianAnonymitySet: med(anonSets),
    meanWaitMinutes: meanWait / MIN,
    p95WaitMinutes: sorted.length ? sorted[Math.floor(sorted.length * 0.95)]! / MIN : null,
    maxWaitHours: sorted.length ? sorted[sorted.length - 1]! / HOUR : null,
    // 非永続の一時領域を使う場合、障害時に失われる投稿数の期待値（リトルの法則：到着率×平均待ち）
    expectedLossAtCrash: approach.kind === "A" || approach.kind === "E" ? 0 : postsPerSecond * meanWait,
    neverWrittenWithinPeriod: never,
    waitedOver24h: waits.filter((w) => w > DAY).length / Math.max(1, waits.length),
  };
}

function main() {
  const outDir = process.argv.find((a) => a.startsWith("--out="))?.slice(6) ?? "docs/research-results/timing-sim";
  mkdirSync(outDir, { recursive: true });
  const rows: ReturnType<typeof simulate>[] = [];
  for (const rate of [3, 10, 30, 100, 300])
    for (const ap of APPROACHES)
      for (const seed of [1, 2, 3]) rows.push(simulate(rate, ap, seed));
  // シード平均
  const groups = new Map<string, typeof rows>();
  for (const r of rows) groups.set(`${r.authsPerDay}|${r.approach}`, [...(groups.get(`${r.authsPerDay}|${r.approach}`) ?? []), r]);
  const avg = (xs: (number | null)[]) => {
    const v = xs.filter((x): x is number => x !== null && Number.isFinite(x));
    return v.length ? Math.round((v.reduce((a, b) => a + b, 0) / v.length) * 1000) / 1000 : null;
  };
  const summary = [...groups.values()].map((rs) => ({
    authsPerDay: rs[0]!.authsPerDay,
    approach: rs[0]!.approach,
    seeds: rs.length,
    posts: avg(rs.map((r) => r.posts)),
    linkageSuccess: avg(rs.map((r) => r.linkageSuccess)),
    medianAnonymitySet: avg(rs.map((r) => r.medianAnonymitySet)),
    meanWaitMinutes: avg(rs.map((r) => r.meanWaitMinutes)),
    p95WaitMinutes: avg(rs.map((r) => r.p95WaitMinutes)),
    maxWaitHours: avg(rs.map((r) => r.maxWaitHours)),
    expectedLossAtCrash: avg(rs.map((r) => r.expectedLossAtCrash)),
    neverWrittenWithinPeriod: avg(rs.map((r) => r.neverWrittenWithinPeriod)),
    waitedOver24h: avg(rs.map((r) => r.waitedOver24h)),
  }));
  writeFileSync(`${outDir}/timing.json`, JSON.stringify({ note: "合成データ。遅れの分布・投稿数は仮定（本文参照）", summary, runs: rows }, null, 1));
  const cols = Object.keys(summary[0]!);
  writeFileSync(`${outDir}/timing.csv`, [cols.join(","), ...summary.map((r) => cols.map((c) => JSON.stringify((r as Record<string, unknown>)[c] ?? "")).join(","))].join("\n"));
  for (const r of summary) console.log(JSON.stringify(r));
}

if (process.argv[1]?.endsWith("timing-sim.ts")) main();
