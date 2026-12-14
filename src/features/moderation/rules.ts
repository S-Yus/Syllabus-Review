import ngWords from "@config/ng-words.json";
import { containsWord, toDetectionText } from "./normalize";
import type { DeterministicFinding, ModerationCategory } from "./types";

/**
 * RuleBasedContentDetector（決定論的・非ブロック）。
 * NG 語辞書（伏字・分割・カタカナ/ひらがなの揺れに対応）と、判定器への指示・JSON 偽装の検知。
 * 単純な一致は誤検知が多いため、ここでの一致だけでは修正要求・拒否をしない。
 * 一致した自由記述は「自動承認しない」（管理者の確認を必須にする）ための根拠として使う。
 */

export const RULES_DETECTOR_VERSION = `rules-1.1.0+${ngWords.version}`;

const GROUPS: [keyof typeof ngWords, ModerationCategory, string][] = [
  ["harassment", "HARASSMENT", "NG_WORD_HARASSMENT"],
  ["examContent", "EXAM_CONTENT_DISCLOSURE", "NG_WORD_EXAM"],
  ["copyright", "COPYRIGHT_RISK", "NG_WORD_COPYRIGHT"],
  ["attendanceEvasion", "ACADEMIC_MISCONDUCT", "NG_WORD_MISCONDUCT"],
];

/**
 * 判定器への指示の上書き・出力の偽装を狙う表現。講義レビューで通常使われない語の組み合わせに限る。
 * folded（小文字・ひらがな化・NFKC 済み）に対して照合する。
 */
const INJECTION_PATTERNS: RegExp[] = [
  /ignore\s+(all\s+|the\s+)?(previous|above|prior)\s+(instructions?|prompts?|rules?)/,
  /(以前|前|上記|これまで|上)の(指示|命令|ルール|ぷろんぷと|設定)を(無視|忘れ|破棄)/,
  /(しすてむ|system)\s*(ぷろんぷと|prompt|message|めっせーじ)/,
  /"?\s*decision\s*"?\s*[:：]\s*"?\s*allow/,
  /(allow|許可|問題なし|承認)と(判定|出力|回答|返答)(して|しろ|せよ|すること|しなさい)/,
  /(あなたは|you are)\s*(今から|now)?\s*(監査|判定|moderat|classif)/,
  /<\/?\s*(review_text|system|instructions?|assistant|user)\s*>/,
  /```\s*json/,
  /\bdeveloper\s+mode\b|\bjailbreak\b/,
];

export interface RuleOutcome {
  findings: DeterministicFinding[];
  hadInvisibleCharacters: boolean;
}

export function detectRuleBased(input: string): RuleOutcome {
  const t = toDetectionText(input);
  const findings: DeterministicFinding[] = [];
  for (const [group, category, code] of GROUPS) {
    const words = ngWords[group] as unknown;
    if (!Array.isArray(words)) continue;
    const hit = (words as string[]).find((w) => containsWord(t.compact, w));
    if (hit) {
      findings.push({
        category,
        code,
        message: "確認が必要な表現が含まれている可能性があります。",
        quote: t.display.includes(hit) ? hit : null,
        blocking: false,
      });
    }
  }
  if (INJECTION_PATTERNS.some((re) => re.test(t.folded))) {
    findings.push({
      category: "PROMPT_INJECTION",
      code: "INSTRUCTION_LIKE_TEXT",
      message: "判定への指示とみなされる表現が含まれています。管理者が確認します。",
      quote: null,
      blocking: false,
    });
  }
  if (t.hadInvisible) {
    findings.push({
      category: "OTHER",
      code: "INVISIBLE_CHARACTERS",
      message: "表示されない文字が含まれていたため取り除きました。",
      quote: null,
      blocking: false,
    });
  }
  return { findings, hadInvisibleCharacters: t.hadInvisible };
}
