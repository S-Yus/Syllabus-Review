import config from "@config/anon-credentials.json";

/**
 * 発行期（学期）の定義。クライアントとサーバーの両方で使う純粋関数のみ。
 *
 * - 開講クラスは終了日で発行期に属する：4〜9 月に終わるものは「Y 年度前期（YS）」、10〜翌 3 月に終わるものは「Y 年度後期（YA）」。
 *   通年・集中講義も終了日で決まる。
 * - 発行期ごとに匿名の投稿権（Semaphore のグループ）を分ける。同じ発行期の講義には 1 人 1 件（D-19・D-26）。
 * - 投稿の受付は、発行期の終わりから `termCloseMonthsAfterEnd` か月後の月末まで。受付終了後はその発行期の講義に投稿できない
 *   （発行記録を削除するため、重複を判定できなくなる）。
 */

export const CIRCUIT_DEPTH = config.circuitDepth;
export const MAX_ISSUANCES_PER_TERM = config.maxIssuancesPerTerm;

export type TermId = `${number}${"S" | "A"}`;
export const TERM_RE = /^(20\d{2})([SA])$/;

export function parseTerm(term: string): { year: number; half: "S" | "A" } | null {
  const m = TERM_RE.exec(term);
  if (!m) return null;
  return { year: Number(m[1]), half: m[2] as "S" | "A" };
}

function ymd(y: number, m: number, d: number): string {
  return `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

function lastDayOfMonth(y: number, m: number): number {
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

/** 開講クラスの終了日（YYYY-MM-DD）から発行期を決める */
export function termOfEndDate(endDate: string): TermId {
  const [y, m] = endDate.split("-").map(Number) as [number, number];
  if (m >= 4 && m <= 9) return `${y}S` as TermId;
  return (m >= 10 ? `${y}A` : `${y - 1}A`) as TermId;
}

/** 発行期の最終月（前期 9 月・後期翌 3 月）の末日 */
export function termEndDate(term: string): string {
  const t = parseTerm(term);
  if (!t) throw new Error("invalid term");
  return t.half === "S" ? ymd(t.year, 9, 30) : ymd(t.year + 1, 3, 31);
}

/** 投稿受付の最終日（この日まで投稿できる） */
export function termCloseDate(term: string): string {
  const t = parseTerm(term);
  if (!t) throw new Error("invalid term");
  const months = config.termCloseMonthsAfterEnd;
  const endMonthIndex = t.half === "S" ? t.year * 12 + 8 : (t.year + 1) * 12 + 2; // 0 始まりの月
  const idx = endMonthIndex + months;
  const y = Math.floor(idx / 12);
  const m = (idx % 12) + 1;
  return ymd(y, m, lastDayOfMonth(y, m));
}

/** 発行期の講義が始まりうる最初の日（通年科目を含めて 4 月 1 日） */
export function termOpenDate(term: string): string {
  const t = parseTerm(term);
  if (!t) throw new Error("invalid term");
  return ymd(t.year, 4, 1);
}

export function isTermAccepting(term: string, today: string): boolean {
  return parseTerm(term) !== null && today <= termCloseDate(term);
}

/** 発行記録・グループを削除してよい日（受付終了＋猶予） */
export function termPurgeAfter(term: string): string {
  const close = new Date(`${termCloseDate(term)}T00:00:00Z`);
  return new Date(close.getTime() + config.purgeGraceDays * 86400_000).toISOString().slice(0, 10);
}

/**
 * ログイン時に発行記録の照合用の値を用意する発行期。
 * 受付中で、かつセッションの有効期間（先読み日数）内に講義が始まりうるもの。
 */
export function termsForSession(today: string): TermId[] {
  const lookahead = new Date(new Date(`${today}T00:00:00Z`).getTime() + config.sessionTagLookaheadDays * 86400_000).toISOString().slice(0, 10);
  const year = Number(today.slice(0, 4));
  const out: TermId[] = [];
  for (let y = year - 2; y <= year + 1; y++) {
    for (const half of ["S", "A"] as const) {
      const term = `${y}${half}` as TermId;
      if (termCloseDate(term) >= today && termOpenDate(term) <= lookahead) out.push(term);
    }
  }
  return out;
}

/** スコープ＝開講クラス（UUID の 128bit 整数）。nullifier は開講クラスごとに独立する */
export function scopeOf(offeringId: string): string {
  const hex = offeringId.replace(/-/g, "").toLowerCase();
  if (!/^[0-9a-f]{32}$/.test(hex)) throw new Error("invalid offering id");
  return BigInt(`0x${hex}`).toString();
}

/**
 * 証明に含めるメッセージ＝入力フォーム ID（サーバーがセッションと開講クラスに結び付けて発行した 128bit 乱数）。
 * 証明を別のフォーム（別セッション）に流用できないようにする。
 */
export function messageOf(formId: string): string {
  if (!/^[A-Za-z0-9_-]{22}$/.test(formId)) throw new Error("invalid form id");
  const b64 = formId.replace(/-/g, "+").replace(/_/g, "/") + "==";
  const bin = atob(b64);
  let hex = "";
  for (let i = 0; i < bin.length; i++) hex += bin.charCodeAt(i).toString(16).padStart(2, "0");
  return BigInt(`0x${hex}`).toString();
}
