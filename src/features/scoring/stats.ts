/**
 * ロバスト統計・分布比較のプリミティブ（純粋関数）。
 */

export function median(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 === 0 ? (s[mid - 1]! + s[mid]!) / 2 : s[mid]!;
}

/** 重み付き中央値（重み合計の 50% 点） */
export function weightedMedian(values: readonly number[], weights: readonly number[]): number | null {
  const pairs = values.map((v, i) => [v, weights[i] ?? 0] as const).filter(([, w]) => w > 0);
  if (pairs.length === 0) return null;
  pairs.sort((a, b) => a[0] - b[0]);
  const total = pairs.reduce((s, [, w]) => s + w, 0);
  let acc = 0;
  for (const [v, w] of pairs) {
    acc += w;
    if (acc >= total / 2) return v;
  }
  return pairs[pairs.length - 1]![0];
}

export function mad(values: readonly number[]): number | null {
  const m = median(values);
  if (m === null) return null;
  return median(values.map((x) => Math.abs(x - m)));
}

export function quantile(values: readonly number[], q: number): number | null {
  if (values.length === 0) return null;
  const s = [...values].sort((a, b) => a - b);
  const pos = (s.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return s[lo]! + (s[hi]! - s[lo]!) * (pos - lo);
}

/** robust_z = 0.6745 * (x - median) / MAD。MAD=0 の場合は null（除算しない） */
export function robustZ(x: number, values: readonly number[]): number | null {
  const m = median(values);
  const d = mad(values);
  if (m === null || d === null || d === 0) return null;
  return (0.6745 * (x - m)) / d;
}

/** Tukey の IQR フェンス（k=3 で極端値）。IQR=0 の場合は null */
export function iqrOutlier(x: number, values: readonly number[], k = 3): boolean | null {
  const q1 = quantile(values, 0.25);
  const q3 = quantile(values, 0.75);
  if (q1 === null || q3 === null) return null;
  const iqr = q3 - q1;
  if (iqr === 0) return null;
  return x < q1 - k * iqr || x > q3 + k * iqr;
}

/** Kish の有効サンプルサイズ n_eff = (Σw)^2 / Σw^2。分母 0 の場合 0 */
export function effectiveSampleSize(weights: readonly number[]): number {
  const s = weights.reduce((a, b) => a + b, 0);
  const s2 = weights.reduce((a, b) => a + b * b, 0);
  return s2 === 0 ? 0 : (s * s) / s2;
}

export function weightedMean(values: readonly number[], weights: readonly number[]): number | null {
  let sw = 0;
  let swx = 0;
  values.forEach((v, i) => {
    const w = weights[i] ?? 0;
    sw += w;
    swx += w * v;
  });
  return sw === 0 ? null : swx / sw;
}

/** 正規化された確率分布へ変換 */
export function toDistribution(counts: readonly number[]): number[] | null {
  const total = counts.reduce((a, b) => a + b, 0);
  if (total === 0) return null;
  return counts.map((c) => c / total);
}

/** Jensen–Shannon Divergence（log2、0〜1） */
export function jensenShannon(p: readonly number[], q: readonly number[]): number {
  const m = p.map((pi, i) => (pi + (q[i] ?? 0)) / 2);
  const kl = (a: readonly number[], b: readonly number[]) =>
    a.reduce((s, ai, i) => (ai > 0 && (b[i] ?? 0) > 0 ? s + ai * Math.log2(ai / b[i]!) : s), 0);
  return 0.5 * kl(p, m) + 0.5 * kl(q, m);
}

function ranks(values: readonly number[]): number[] {
  const idx = values.map((v, i) => [v, i] as const).sort((a, b) => a[0] - b[0]);
  const r = new Array<number>(values.length);
  let i = 0;
  while (i < idx.length) {
    let j = i;
    while (j + 1 < idx.length && idx[j + 1]![0] === idx[i]![0]) j++;
    const avg = (i + j) / 2 + 1;
    for (let k = i; k <= j; k++) r[idx[k]![1]] = avg;
    i = j + 1;
  }
  return r;
}

/** Spearman の順位相関（同順位は平均順位）。分散 0 または n<3 の場合 null */
export function spearman(x: readonly number[], y: readonly number[]): number | null {
  if (x.length !== y.length || x.length < 3) return null;
  const rx = ranks(x);
  const ry = ranks(y);
  const mx = rx.reduce((a, b) => a + b, 0) / rx.length;
  const my = ry.reduce((a, b) => a + b, 0) / ry.length;
  let num = 0;
  let dx = 0;
  let dy = 0;
  for (let i = 0; i < rx.length; i++) {
    num += (rx[i]! - mx) * (ry[i]! - my);
    dx += (rx[i]! - mx) ** 2;
    dy += (ry[i]! - my) ** 2;
  }
  if (dx === 0 || dy === 0) return null;
  return num / Math.sqrt(dx * dy);
}

/** 文字 n-gram 集合 */
export function shingles(text: string, n = 3): Set<string> {
  const chars = Array.from(text);
  const out = new Set<string>();
  if (chars.length < n) {
    if (chars.length > 0) out.add(chars.join(""));
    return out;
  }
  for (let i = 0; i + n <= chars.length; i++) out.add(chars.slice(i, i + n).join(""));
  return out;
}

export function jaccard(a: ReadonlySet<string>, b: ReadonlySet<string>): number {
  if (a.size === 0 && b.size === 0) return 0;
  let inter = 0;
  for (const x of a) if (b.has(x)) inter++;
  return inter / (a.size + b.size - inter);
}

/** 最大剰余法で整数パーセントに丸める（合計 100 を保証） */
export function largestRemainderPercent(counts: readonly number[]): number[] {
  const total = counts.reduce((a, b) => a + b, 0);
  if (total === 0) return counts.map(() => 0);
  const raw = counts.map((c) => (c / total) * 100);
  const floors = raw.map(Math.floor);
  let remaining = 100 - floors.reduce((a, b) => a + b, 0);
  const order = raw.map((r, i) => [r - Math.floor(r), i] as const).sort((a, b) => b[0] - a[0] || a[1] - b[1]);
  for (const [, i] of order) {
    if (remaining <= 0) break;
    floors[i]! += 1;
    remaining--;
  }
  return floors;
}

export const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));
