import ngWords from "@config/ng-words.json";
import type { ScoringConfig } from "../config";
import { buildResult, type DetectorResult, type FlagCandidate } from "../types";

export const CONTENT_DETECTOR_VERSION = `content-1.0.0+${ngWords.version}`;

/** 投稿前に修正を求める明確な個人特定情報・禁止コンテンツ */
export type BlockingReason = "EMAIL_ADDRESS" | "PHONE_NUMBER" | "STUDENT_ID" | "URL" | "SNS_HANDLE" | "HTML_MARKUP";

export const BLOCKING_MESSAGES: Record<BlockingReason, string> = {
  EMAIL_ADDRESS: "メールアドレスのような文字列が含まれています。",
  PHONE_NUMBER: "電話番号のような文字列が含まれています。",
  STUDENT_ID: "学籍番号のような文字列が含まれています。",
  URL: "URL は投稿できません。",
  SNS_HANDLE: "SNSアカウントのような文字列が含まれています。",
  HTML_MARKUP: "HTMLタグやスクリプトは投稿できません。",
};

const PATTERNS: [BlockingReason, RegExp][] = [
  ["EMAIL_ADDRESS", /[a-z0-9._%+-]+\s*(?:@|＠|\(at\)|\[at\])\s*[a-z0-9-]+(?:\.[a-z0-9-]+)+/i],
  ["URL", /(?:https?:\/\/|www\.)\S+|\b[a-z0-9-]+\.(?:com|net|org|jp|io|me|ly|co|app|dev|info|xyz|link)\b/i],
  ["PHONE_NUMBER", /(?<!\d)0\d{1,4}[-\s(]?\d{1,4}[-\s)]?\d{3,4}(?!\d)/],
  // 学籍番号の公式形式は未確認のため、英字 2 文字 + 数字 5〜6 桁、または 8 桁以上の連続数字を「学籍番号らしい」とみなす（要確認事項）
  ["STUDENT_ID", /(?<![a-z0-9])[a-z]{2}\d{5,6}(?![a-z0-9])|(?<!\d)\d{8,}(?!\d)/i],
  ["SNS_HANDLE", /(?<![a-z0-9.])@[a-z0-9_]{3,30}\b|\b(?:line\s*id|discord|instagram|insta|twitter)\s*[:：]?\s*[a-z0-9_.-]{3,}/i],
  ["HTML_MARKUP", /<\s*\/?\s*[a-z][^>]*>|javascript:|on[a-z]+\s*=/i],
];

export interface ContentSafetyOutcome {
  blocking: BlockingReason[];
  result: DetectorResult;
}

function containsAny(text: string, words: readonly string[]): boolean {
  const lower = text.toLowerCase();
  return words.some((w) => lower.includes(w.toLowerCase()));
}

/**
 * ContentSafetyDetector
 * - 明確な個人情報（メール・電話・学籍番号形式・URL・SNS）は投稿前に拒否し修正を促す
 * - NG 語辞書は部分一致で「要審査」とするのみ。自動削除しない（正当な批判を妨げない）
 * - 該当時は自由記述のみ保留し、構造化項目は別途公開可能とする
 */
export function detectContentSafety(normalizedComment: string | null, cfg: ScoringConfig): ContentSafetyOutcome {
  if (!normalizedComment) {
    return { blocking: [], result: buildResult("ContentSafetyDetector", CONTENT_DETECTOR_VERSION, "content", []) };
  }
  const blocking: BlockingReason[] = [];
  for (const [reason, re] of PATTERNS) if (re.test(normalizedComment)) blocking.push(reason);

  const flags: FlagCandidate[] = [];
  const review = cfg.penalties.contentNeedsReview;
  if (containsAny(normalizedComment, ngWords.harassment)) {
    flags.push({ flagType: "HARASSMENT", severity: "HIGH", reasonCode: "NG_WORD_HARASSMENT", penalty: review });
  }
  if (containsAny(normalizedComment, ngWords.examContent) || containsAny(normalizedComment, ngWords.attendanceEvasion)) {
    flags.push({ flagType: "EXAM_CONTENT_RISK", severity: "MEDIUM", reasonCode: "NG_WORD_EXAM_OR_MISCONDUCT", penalty: review });
  }
  if (containsAny(normalizedComment, ngWords.copyright)) {
    flags.push({ flagType: "COPYRIGHT_RISK", severity: "MEDIUM", reasonCode: "NG_WORD_COPYRIGHT", penalty: review });
  }
  const result = buildResult("ContentSafetyDetector", CONTENT_DETECTOR_VERSION, "content", flags, {
    overrides: flags.length > 0 ? ["HOLD_COMMENT"] : [],
  });
  return { blocking, result };
}
