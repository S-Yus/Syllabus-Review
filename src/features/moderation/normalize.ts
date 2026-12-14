import { normalizeComment } from "@/features/reviews/text";

/**
 * 検知用の正規化（表示・保存用の normalizeComment より強い）。
 * - NFKC（全角英数・半角カナの統一）、ゼロ幅文字・双方向制御文字の除去（normalizeComment）
 * - 英字の小文字化、カタカナ → ひらがな
 * - compact：空白・句読点・記号を除去した文字列（「死 ね」「し.ね」のような分割表現の検知用）
 * 伏字（○・〇・●・*・×）は compact でも残し、辞書照合側でワイルドカードとして扱う。
 */

export const MASK_CHARS = "○〇●◯*＊×✕□■";
const MASK_RE = new RegExp(`[${MASK_CHARS.replace(/[*]/g, "\\*")}]`, "u");

function kataToHira(s: string): string {
  return s.replace(/[ァ-ヶ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60));
}

export interface DetectionText {
  /** normalizeComment 済み（保存・LLM 入力と同じ） */
  display: string;
  /** 小文字・ひらがな化 */
  folded: string;
  /** folded から空白・句読点・記号を除去（伏字は残す） */
  compact: string;
  /** ゼロ幅文字・双方向制御文字などの不可視文字が含まれていたか */
  hadInvisible: boolean;
}

const INVISIBLE_ANY = /[​-‏‪-‮⁠-⁤⁦-⁩﻿­᠎]/u;

export function toDetectionText(input: string): DetectionText {
  const display = normalizeComment(input).text;
  const folded = kataToHira(display.toLowerCase());
  const compact = Array.from(folded)
    .filter((c) => MASK_RE.test(c) || !/[\s\p{P}\p{S}]/u.test(c))
    .join("");
  return { display, folded, compact, hadInvisible: INVISIBLE_ANY.test(input) };
}

/** 辞書語の照合用の正規化（ひらがな化・小文字化・記号除去） */
export function foldWord(word: string): string {
  return toDetectionText(word).compact;
}

/**
 * 伏字を考慮した部分一致。word（2 文字以上）の 1 文字が伏字に置き換わっていても一致とみなす。
 * 例：「無能」は「無○」に一致。1 文字の語・伏字だけの一致は対象外。
 */
export function containsWord(compact: string, word: string): boolean {
  const w = foldWord(word);
  if (!w) return false;
  if (compact.includes(w)) return true;
  const chars = Array.from(w);
  if (chars.length < 2) return false;
  const text = Array.from(compact);
  outer: for (let i = 0; i + chars.length <= text.length; i++) {
    let masked = 0;
    for (let j = 0; j < chars.length; j++) {
      const t = text[i + j]!;
      if (t === chars[j]) continue;
      if (MASK_RE.test(t) && masked === 0) {
        masked++;
        continue;
      }
      continue outer;
    }
    // 先頭・末尾 1 文字ずつだけが一致する 2 文字語の伏字（「○ね」など）は曖昧すぎるので除外
    if (masked === 1 && chars.length === 2) continue;
    return true;
  }
  return false;
}
