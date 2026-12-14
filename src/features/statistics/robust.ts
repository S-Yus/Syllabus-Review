/**
 * 頑健な集計量（純粋関数）。Phase 2 の比較評価（docs/ROBUST_STATISTICS.md）で使う。
 *
 * - 値 xs と重み ws（現行の品質×鮮度の重み。GPA 帯は重みに使わない）を受け取る。
 * - 各関数は推定値に加えて、各レビューの「実効的な重みの割合」（0〜1）を返す。
 *   不当な重み低下（正当なレビューの影響の削減）を同じ物差しで測るため。
 * - 独立した検知ではない：どの推定量も「この投稿は不正」とは判定しない。
 */

export interface Estimate {
  value: number | null;
  /** 各要素の影響の残存割合（1＝そのまま、0＝除外）。中央値など要素単位で定義できない場合は null */
  retained: number[] | null;
}

function sortedPairs(xs: readonly number[], ws: readonly number[]) {
  return xs
    .map((x, i) => ({ x, w: Math.max(0, ws[i] ?? 0), i }))
    .filter((p) => p.w > 0)
    .sort((a, b) => a.x - b.x || a.i - b.i);
}

/** 重み付き分位点（累積重みが q·Σw に達する最小の値） */
export function weightedQuantile(xs: readonly number[], ws: readonly number[], q: number): number | null {
  const p = sortedPairs(xs, ws);
  if (p.length === 0) return null;
  const total = p.reduce((s, a) => s + a.w, 0);
  const target = q * total;
  let acc = 0;
  for (const a of p) {
    acc += a.w;
    if (acc >= target - 1e-12) return a.x;
  }
  return p[p.length - 1]!.x;
}

export function weightedMeanEstimate(xs: readonly number[], ws: readonly number[]): Estimate {
  let sw = 0;
  let swx = 0;
  xs.forEach((x, i) => {
    const w = Math.max(0, ws[i] ?? 0);
    sw += w;
    swx += w * x;
  });
  return { value: sw === 0 ? null : swx / sw, retained: xs.map(() => 1) };
}

/**
 * 重み付きトリム平均：重みの下側 α・上側 α を（境界の要素は按分して）除き、残りの重み付き平均。
 * α=0 は重み付き平均、α→0.5 は重み付き中央値に近づく。
 */
export function trimmedMean(xs: readonly number[], ws: readonly number[], alpha: number): Estimate {
  if (!(alpha >= 0 && alpha < 0.5)) throw new RangeError("alpha must be in [0, 0.5)");
  const p = sortedPairs(xs, ws);
  const retained = xs.map(() => 0);
  if (p.length === 0) return { value: null, retained };
  const total = p.reduce((s, a) => s + a.w, 0);
  const cut = alpha * total;
  let below = 0;
  let sw = 0;
  let swx = 0;
  for (const a of p) {
    const lo = below;
    const hi = below + a.w;
    below = hi;
    // [cut, total - cut] と [lo, hi] の重なり
    const keep = Math.max(0, Math.min(hi, total - cut) - Math.max(lo, cut));
    if (keep <= 0) continue;
    sw += keep;
    swx += keep * a.x;
    retained[a.i] = keep / a.w;
  }
  return { value: sw === 0 ? null : swx / sw, retained };
}

/** 重み付きウィンザー化平均：下側 α・上側 α の分位点で値を切り詰めてから重み付き平均 */
export function winsorizedMean(xs: readonly number[], ws: readonly number[], alpha: number): Estimate {
  const lo = weightedQuantile(xs, ws, alpha);
  const hi = weightedQuantile(xs, ws, 1 - alpha);
  const center = weightedQuantile(xs, ws, 0.5);
  if (lo === null || hi === null || center === null) return { value: null, retained: xs.map(() => 0) };
  const clipped = xs.map((x) => Math.min(hi, Math.max(lo, x)));
  const est = weightedMeanEstimate(clipped, ws);
  // 影響の残存：中心からの距離がどれだけ縮んだか
  const retained = xs.map((x, i) => (x === center ? 1 : Math.abs(clipped[i]! - center) / Math.abs(x - center)));
  return { value: est.value, retained };
}

/**
 * Huber の M 推定（反復再重み付け）。尺度は重み付き MAD×1.4826。
 * 1〜5 の評点では MAD が 0 になりやすいため、尺度に下限 minScale を設ける（0 除算と過度な切り捨てを防ぐ）。
 */
export function huberMean(
  xs: readonly number[],
  ws: readonly number[],
  opts: { k?: number; minScale?: number; maxIter?: number } = {},
): Estimate {
  const k = opts.k ?? 1.345;
  const minScale = opts.minScale ?? 0.5;
  const p = sortedPairs(xs, ws);
  if (p.length === 0) return { value: null, retained: xs.map(() => 0) };
  let mu = weightedQuantile(xs, ws, 0.5)!;
  const absDev = xs.map((x) => Math.abs(x - mu));
  const scale = Math.max(minScale, 1.4826 * (weightedQuantile(absDev, ws, 0.5) ?? 0));
  let factors = xs.map(() => 1);
  for (let it = 0; it < (opts.maxIter ?? 50); it++) {
    factors = xs.map((x) => {
      const r = Math.abs(x - mu) / scale;
      return r <= k ? 1 : k / r;
    });
    let sw = 0;
    let swx = 0;
    xs.forEach((x, i) => {
      const w = Math.max(0, ws[i] ?? 0) * factors[i]!;
      sw += w;
      swx += w * x;
    });
    const next = sw === 0 ? mu : swx / sw;
    if (Math.abs(next - mu) < 1e-9) {
      mu = next;
      break;
    }
    mu = next;
  }
  return { value: mu, retained: factors };
}

/** 重み付き中央値（推定量として）。要素単位の影響は定義しない */
export function weightedMedianEstimate(xs: readonly number[], ws: readonly number[]): Estimate {
  return { value: weightedQuantile(xs, ws, 0.5), retained: null };
}

/**
 * 事前分布への縮小（ベイズ推定の事後平均）。評点の各カテゴリに Dirichlet(m·p0) を置いたときの平均は
 * (Σw·x + m·μ0) / (Σw + m)。件数が少ないほど事前平均 μ0（全講義の平均など）に寄る。
 * 縮小は「少数のレビューで断定しない」ための調整であり、攻撃への耐性を目的としない。
 */
export function shrinkToPrior(xs: readonly number[], ws: readonly number[], prior: { mean: number; strength: number }): Estimate {
  let sw = 0;
  let swx = 0;
  xs.forEach((x, i) => {
    const w = Math.max(0, ws[i] ?? 0);
    sw += w;
    swx += w * x;
  });
  if (sw + prior.strength === 0) return { value: null, retained: xs.map(() => 0) };
  return { value: (swx + prior.strength * prior.mean) / (sw + prior.strength), retained: xs.map(() => 1) };
}

/** トリム平均を事前平均へ縮小（実効件数は残った重みの合計） */
export function shrunkTrimmedMean(
  xs: readonly number[],
  ws: readonly number[],
  alpha: number,
  prior: { mean: number; strength: number },
): Estimate {
  const t = trimmedMean(xs, ws, alpha);
  if (t.value === null) return t;
  const kept = t.retained!.reduce((s, r, i) => s + r * Math.max(0, ws[i] ?? 0), 0);
  return { value: (kept * t.value + prior.strength * prior.mean) / (kept + prior.strength), retained: t.retained };
}

/**
 * カテゴリ項目の Dirichlet–Multinomial 事後平均：(重み付き件数 + m·p0) / (Σ + m)。
 * p0 は事前の分布（全講義の分布など）。件数が少ないとき極端な 0%・100% を避ける。
 */
export function dirichletPosterior(
  weighted: Readonly<Record<string, number>>,
  prior: Readonly<Record<string, number>>,
  strength: number,
): Record<string, number> {
  const keys = [...new Set([...Object.keys(weighted), ...Object.keys(prior)])];
  const priorTotal = keys.reduce((s, k) => s + (prior[k] ?? 0), 0) || 1;
  const total = keys.reduce((s, k) => s + (weighted[k] ?? 0), 0) + strength;
  const out: Record<string, number> = {};
  for (const k of keys) out[k] = total === 0 ? 0 : ((weighted[k] ?? 0) + (strength * (prior[k] ?? 0)) / priorTotal) / total;
  return out;
}

/** 正規化した重み付き割合 */
export function proportions(weighted: Readonly<Record<string, number>>): Record<string, number> {
  const total = Object.values(weighted).reduce((a, b) => a + b, 0);
  return Object.fromEntries(Object.entries(weighted).map(([k, v]) => [k, total === 0 ? 0 : v / total]));
}

/** 全変動距離（0〜1） */
export function totalVariation(p: Readonly<Record<string, number>>, q: Readonly<Record<string, number>>): number {
  const keys = new Set([...Object.keys(p), ...Object.keys(q)]);
  let s = 0;
  for (const k of keys) s += Math.abs((p[k] ?? 0) - (q[k] ?? 0));
  return s / 2;
}
