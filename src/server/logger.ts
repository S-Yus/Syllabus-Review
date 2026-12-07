/**
 * 許可リスト方式のロガー。
 * - イベント名と、事前に許可したキーの「プリミティブ値」のみを出力する。
 * - メールアドレス・OTP・Cookie・トークン・IP・リクエストボディ・自由記述は構造上出力できない。
 * - 認証イベントと投稿イベントに共通のトレース ID を付与しない。
 */

const ALLOWED_KEYS = new Set([
  "route",
  "method",
  "status",
  "code",
  "durationMs",
  "job",
  "count",
  "processed",
  "deleted",
  "outcome",
  "provider",
  "version",
  "component",
  "errorName",
]);

type Level = "info" | "warn" | "error";
type Fields = Record<string, string | number | boolean | undefined>;

const SENSITIVE_VALUE = /@|\b\d{8}\b|bearer|cookie|token|secret|otp/i;

function sanitize(fields: Fields): Record<string, string | number | boolean> {
  const out: Record<string, string | number | boolean> = {};
  for (const [k, v] of Object.entries(fields)) {
    if (!ALLOWED_KEYS.has(k) || v === undefined) continue;
    if (typeof v === "string") {
      // 値に個人情報らしき文字列が混入していれば伏せる（多層防御）
      out[k] = SENSITIVE_VALUE.test(v) ? "[redacted]" : v.slice(0, 120);
    } else {
      out[k] = v;
    }
  }
  return out;
}

function emit(level: Level, event: string, fields: Fields = {}) {
  if (process.env.NODE_ENV === "test" && process.env.LOG_IN_TESTS !== "1") return;
  const line = JSON.stringify({ level, event: event.replace(/[^a-z0-9_.-]/gi, "_"), ...sanitize(fields) });
  if (level === "error") console.error(line);
  else if (level === "warn") console.warn(line);
  else console.log(line);
}

export const logger = {
  info: (event: string, fields?: Fields) => emit("info", event, fields),
  warn: (event: string, fields?: Fields) => emit("warn", event, fields),
  error: (event: string, fields?: Fields) => emit("error", event, fields),
  /** テスト用 */
  _sanitize: sanitize,
};
