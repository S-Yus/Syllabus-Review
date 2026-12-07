/**
 * 日付ユーティリティ（Asia/Tokyo 基準）。永続 DB には JST の日付（時刻なし）のみを保存する。
 */
const JST_OFFSET_MS = 9 * 60 * 60 * 1000;

/** JST の暦日 "YYYY-MM-DD" */
export function jstDateString(d: Date = new Date()): string {
  return new Date(d.getTime() + JST_OFFSET_MS).toISOString().slice(0, 10);
}

/** @db.Date 列に保存する値（JST 暦日の UTC 0 時） */
export function jstDate(d: Date = new Date()): Date {
  return new Date(`${jstDateString(d)}T00:00:00.000Z`);
}

export function addDays(date: Date, days: number): Date {
  return new Date(date.getTime() + days * 86400_000);
}

/** @db.Date 値を "YYYY-MM-DD" に */
export function dateOnly(d: Date | null | undefined): string | null {
  return d ? d.toISOString().slice(0, 10) : null;
}

export function formatJstDate(d: Date | string | null | undefined): string {
  if (!d) return "—";
  const s = typeof d === "string" ? d : dateOnly(d)!;
  const [y, m, day] = s.split("-");
  return `${y}年${Number(m)}月${Number(day)}日`;
}
