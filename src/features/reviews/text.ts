/**
 * 自由記述の正規化（クライアント・サーバー共用）。
 * - Unicode NFKC 正規化
 * - ゼロ幅文字・BOM・双方向制御文字の除去
 * - 改行は \n に統一（連続改行は 2 つまで）
 * - 文字数は書記素クラスタ単位で数える（絵文字等の結合文字を 1 文字として扱う）
 */

// eslint-disable-next-line no-misleading-character-class
const INVISIBLE_RE = /[​-‏‪-‮⁠-⁤⁦-⁩﻿­᠎]/g;
// 改行・タブ以外の制御文字
// eslint-disable-next-line no-control-regex
const CONTROL_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/;

export interface NormalizedText {
  text: string;
  length: number;
  hasControlChars: boolean;
}

export function countGraphemes(text: string): number {
  if (typeof Intl !== "undefined" && "Segmenter" in Intl) {
    const seg = new Intl.Segmenter("ja", { granularity: "grapheme" });
    let n = 0;
    for (const _ of seg.segment(text)) n++;
    return n;
  }
  return Array.from(text).length;
}

export function normalizeComment(input: string): NormalizedText {
  const unified = input.replace(/\r\n?/g, "\n").replace(/\t/g, " ");
  const hasControlChars = CONTROL_RE.test(unified);
  const text = unified
    .normalize("NFKC")
    .replace(INVISIBLE_RE, "")
    .replace(/[ 　]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return { text, length: countGraphemes(text), hasControlChars };
}

/** 重複判定用の強い正規化（空白・記号を除去し小文字化） */
export function normalizeForDuplicate(text: string): string {
  return normalizeComment(text)
    .text.toLowerCase()
    .replace(/[\s\p{P}\p{S}]+/gu, "");
}
