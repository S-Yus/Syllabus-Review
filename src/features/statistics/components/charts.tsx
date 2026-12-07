"use client";

import { Bar, BarChart, CartesianGrid, LabelList, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";

/**
 * 単一系列の棒グラフ（凡例不要：カテゴリは軸ラベルで識別）。
 * - 色は全画面で統一（--color-viz）。値ラベルはテキスト色。
 * - ホバー時のツールチップ + 表形式の代替表示（スクリーンリーダー・色覚多様性への配慮）
 */
export interface BarDatum {
  label: string;
  percent: number;
}

function ChartTooltip({ active, payload }: { active?: boolean; payload?: { payload: BarDatum }[] }) {
  if (!active || !payload?.length) return null;
  const d = payload[0]!.payload;
  return (
    <div className="rounded-md border border-border bg-surface px-3 py-2 text-xs text-ink shadow-sm">
      <p className="font-semibold">{d.label}</p>
      <p>{d.percent}%</p>
    </div>
  );
}

export function PercentBarChart({ data, caption, height = 200 }: { data: BarDatum[]; caption: string; height?: number }) {
  return (
    <figure className="space-y-2">
      <div style={{ height }} aria-hidden>
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={data} margin={{ top: 20, right: 8, bottom: 0, left: -16 }} barCategoryGap="28%">
            <CartesianGrid vertical={false} stroke="var(--color-viz-grid)" />
            <XAxis dataKey="label" tickLine={false} axisLine={{ stroke: "var(--color-border)" }} tick={{ fill: "var(--color-ink-muted)", fontSize: 12 }} />
            <YAxis
              domain={[0, 100]}
              ticks={[0, 25, 50, 75, 100]}
              tickFormatter={(v: number) => `${v}%`}
              tickLine={false}
              axisLine={false}
              tick={{ fill: "var(--color-ink-muted)", fontSize: 11 }}
            />
            <Tooltip content={<ChartTooltip />} cursor={{ fill: "var(--color-accent-soft)" }} />
            <Bar dataKey="percent" fill="var(--color-viz)" radius={[4, 4, 0, 0]} maxBarSize={48} isAnimationActive={false}>
              <LabelList dataKey="percent" position="top" formatter={(v: unknown) => `${v}%`} style={{ fill: "var(--color-ink)", fontSize: 11 }} />
            </Bar>
          </BarChart>
        </ResponsiveContainer>
      </div>
      <figcaption className="text-xs text-ink-muted">{caption}</figcaption>
      <details className="text-sm">
        <summary className="cursor-pointer text-accent">表で見る</summary>
        <table className="mt-2 w-full text-left text-sm">
          <caption className="sr-only">{caption}</caption>
          <thead>
            <tr className="border-b border-border">
              <th scope="col" className="py-1 font-medium">区分</th>
              <th scope="col" className="py-1 text-right font-medium">割合</th>
            </tr>
          </thead>
          <tbody>
            {data.map((d) => (
              <tr key={d.label} className="border-b border-border/60">
                <th scope="row" className="py-1 font-normal">{d.label}</th>
                <td className="py-1 text-right tabular-nums">{d.percent}%</td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </figure>
  );
}

/** 事実情報の横棒（HTML のみ。数値は常に表示されるため色だけに依存しない） */
export function FactBars({ items }: { items: { label: string; percent: number }[] }) {
  return (
    <ul className="space-y-1.5">
      {items.map((i) => (
        <li key={i.label} className="grid grid-cols-[minmax(7rem,40%)_1fr_3rem] items-center gap-2 text-sm">
          <span className="truncate" title={i.label}>{i.label}</span>
          <span className="h-2 rounded-full bg-viz-grid" aria-hidden>
            <span className="block h-2 rounded-full bg-viz" style={{ width: `${Math.max(i.percent, 1)}%` }} />
          </span>
          <span className="text-right tabular-nums text-ink-muted">{i.percent}%</span>
        </li>
      ))}
    </ul>
  );
}
