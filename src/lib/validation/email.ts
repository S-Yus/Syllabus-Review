/**
 * 大学メールアドレスの厳密な検証。
 * - 部分一致ではなく、構文解析したドメインを完全一致で比較する
 * - ASCII 印字可能文字以外（制御文字・改行・Unicode 類似文字）を拒否する
 * - "+" 等のサブアドレス（エイリアス）形式を拒否する
 * - 学生用ローカル部パターン（公式資料で確認済みのもの）が設定されている場合のみ在学生形式として判定する
 */

export type EmailValidationResult =
  | { ok: true; normalized: string; localPart: string; domain: string; matchesStudentPattern: boolean }
  | { ok: false; reason: EmailRejectReason };

export type EmailRejectReason =
  | "EMPTY"
  | "TOO_LONG"
  | "INVALID_CHARACTERS"
  | "INVALID_FORMAT"
  | "DOMAIN_NOT_ALLOWED"
  | "ALIAS_NOT_ALLOWED"
  | "NOT_STUDENT_FORMAT";

const LOCAL_PART_RE = /^[A-Za-z0-9](?:[A-Za-z0-9._-]{0,62}[A-Za-z0-9])?$/;
const DOMAIN_LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

export interface EmailPolicy {
  allowedDomain: string;
  studentPattern: RegExp | null;
  /** true の場合、学生パターン不一致を拒否する */
  requireStudentPattern: boolean;
}

export function validateUniversityEmail(input: unknown, policy: EmailPolicy): EmailValidationResult {
  if (typeof input !== "string") return { ok: false, reason: "INVALID_FORMAT" };
  // 制御文字・改行は trim 前に拒否する（ヘッダインジェクション対策）
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(input)) return { ok: false, reason: "INVALID_CHARACTERS" };
  const value = input.trim();
  if (value.length === 0) return { ok: false, reason: "EMPTY" };
  if (value.length > 254) return { ok: false, reason: "TOO_LONG" };
  // ASCII 印字可能文字（空白を除く）以外を拒否：全角文字やキリル文字等による類似ドメインを防ぐ
  if (!/^[\x21-\x7e]+$/.test(value)) return { ok: false, reason: "INVALID_CHARACTERS" };

  const parts = value.split("@");
  if (parts.length !== 2) return { ok: false, reason: "INVALID_FORMAT" };
  const [localRaw, domainRaw] = parts as [string, string];
  if (!localRaw || !domainRaw) return { ok: false, reason: "INVALID_FORMAT" };
  if (localRaw.includes("+")) return { ok: false, reason: "ALIAS_NOT_ALLOWED" };
  if (!LOCAL_PART_RE.test(localRaw) || localRaw.includes("..")) return { ok: false, reason: "INVALID_FORMAT" };

  const domain = domainRaw.toLowerCase();
  if (domain.endsWith(".") || domain.startsWith(".")) return { ok: false, reason: "INVALID_FORMAT" };
  const labels = domain.split(".");
  if (labels.some((l) => !DOMAIN_LABEL_RE.test(l))) return { ok: false, reason: "INVALID_FORMAT" };
  // Punycode (xn--) は許可ドメインに含まれない限り完全一致比較で自然に拒否される
  if (domain !== policy.allowedDomain.toLowerCase()) return { ok: false, reason: "DOMAIN_NOT_ALLOWED" };

  const localPart = localRaw.toLowerCase();
  const matchesStudentPattern = policy.studentPattern ? policy.studentPattern.test(localPart) : false;
  if (policy.requireStudentPattern && !matchesStudentPattern) return { ok: false, reason: "NOT_STUDENT_FORMAT" };

  return { ok: true, normalized: `${localPart}@${domain}`, localPart, domain, matchesStudentPattern };
}
