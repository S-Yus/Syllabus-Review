import type { DeterministicFinding } from "./types";
import { toDetectionText } from "./normalize";

/**
 * PersonalInformationDetector（決定論的・LLM の前に実行）。
 * 明確な連絡先・識別子を含む自由記述は LLM に送らず、投稿前に修正を求める。
 * これにより、利用者が誤って書いた個人情報がローカル推論サーバーにも渡らない。
 */

export const PII_DETECTOR_VERSION = "pii-1.1.0";

export type PiiCode = "EMAIL_ADDRESS" | "PHONE_NUMBER" | "STUDENT_ID" | "URL" | "SNS_HANDLE" | "HTML_MARKUP" | "POSTAL_ADDRESS";

export const PII_MESSAGES: Record<PiiCode, string> = {
  EMAIL_ADDRESS: "メールアドレスのような文字列が含まれています。",
  PHONE_NUMBER: "電話番号のような文字列が含まれています。",
  STUDENT_ID: "学籍番号のような文字列が含まれています。",
  URL: "URL は投稿できません。",
  SNS_HANDLE: "SNSアカウントのような文字列が含まれています。",
  HTML_MARKUP: "HTMLタグやスクリプトは投稿できません。",
  POSTAL_ADDRESS: "郵便番号・住所のような文字列が含まれています。",
};

/** [コード, 正規表現, 空白を詰めた本文にも適用するか（日付・数量の誤検知を避けるため英字を含む形式のみ）] */
const PATTERNS: [PiiCode, RegExp, boolean?][] = [
  ["EMAIL_ADDRESS", /[a-z0-9._%+-]+\s*(?:@|\(at\)|\[at\]|あっと)\s*[a-z0-9-]+(?:\s*(?:\.|\(dot\)|\[dot\])\s*[a-z0-9-]+)+/i, true],
  ["URL", /(?:https?:\/\/|www\.)\S+|\b[a-z0-9-]+\.(?:com|net|org|jp|io|me|ly|co|app|dev|info|xyz|link)\b/i],
  ["PHONE_NUMBER", /(?<!\d)0\d{1,4}[-\s(]?\d{1,4}[-\s)]?\d{3,4}(?!\d)/],
  // 学籍番号の公式形式は学部（英字 2 文字＋数字 5 桁）のみ確認済み。大学院等は未確認のため 5〜6 桁・8 桁以上の数字も対象
  ["STUDENT_ID", /(?<![a-z0-9])[a-z]{2}\s?\d{5,6}(?![a-z0-9])|(?<!\d)\d{8,}(?!\d)/i],
  ["STUDENT_ID", /(?<![a-z0-9])[a-z]{2}\d{5,6}(?![a-z0-9])/i, true],
  ["SNS_HANDLE", /(?<![a-z0-9.])@[a-z0-9_]{3,30}\b|\b(?:line\s*id|discord|instagram|insta|twitter|x\s*id)\s*[:]?\s*[a-z0-9_.-]{3,}/i],
  ["HTML_MARKUP", /<\s*\/?\s*[a-z][^>]*>|javascript:|on[a-z]+\s*=/i],
  ["POSTAL_ADDRESS", /〒\s*\d{3}-?\d{4}|(?<!\d)\d{3}-\d{4}(?!\d)|[都道府県]\S{1,6}[市区町村]\S{0,10}\d+(?:丁目|番地?|-\d+)/],
];

/** 検知対象：NFKC・不可視文字除去後の本文、および数字・英字の間の空白を詰めた本文（分割回避対策） */
export function detectPersonalInformation(input: string): DeterministicFinding[] {
  const t = toDetectionText(input);
  // 「a a 1 2 3 4 5」「foo @ example . com」のような空白による分割を詰める
  const squeezed = t.display.replace(/(?<=[0-9a-z@.])\s+(?=[0-9a-z@.])/gi, "");
  const out: DeterministicFinding[] = [];
  const seen = new Set<PiiCode>();
  for (const [code, re, useSqueezed] of PATTERNS) {
    if (seen.has(code)) continue;
    const m = re.exec(t.display) ?? (useSqueezed ? re.exec(squeezed) : null);
    if (!m) continue;
    seen.add(code);
    out.push({
      category: "PERSONAL_INFORMATION",
      code,
      message: PII_MESSAGES[code],
      quote: t.display.includes(m[0]) ? m[0] : null,
      blocking: true,
    });
  }
  return out;
}
