import { COMMENT_MAX_LENGTH } from "@/features/reviews/schema";
import { countGraphemes } from "@/features/reviews/text";
import { toDetectionText } from "./normalize";
import { detectPersonalInformation } from "./pii";
import { detectRuleBased } from "./rules";

/**
 * 修正案の検証（決定論的）。LLM の修正案は次のいずれかに当たれば利用者に示さない：
 * - 元の文章にない数字・事実語（課題・試験・出席・時間など）を加えている（新しい事実の生成）
 * - 元の文章にない好意的な評価語を加えている（批判を好意的な評価に変える）
 * - 個人情報・URL・HTML を含む、または人格攻撃などの要審査語が残る
 * - 長すぎる・元の文章との重なりが小さすぎる（別の文章になっている）
 * この検査は「捏造の可能性が高いもの」を落とす安全側のフィルタで、意味の保存を保証するものではない。
 */

export const REVISION_GUARD_VERSION = "revision-guard-1.1.0";

/** 講義の事実に当たる語（元の文章にない場合は追加とみなす） */
const FACT_TERMS = [
  "課題", "レポート", "宿題", "小テスト", "テスト", "試験", "中間", "期末", "出席", "出欠", "遅刻", "毎週", "毎回", "隔週",
  "時間", "単位", "評価", "成績", "配点", "%", "グループ", "発表", "プレゼン", "実験", "演習", "教科書", "資料",
  "スライド", "オンライン", "対面", "録画", "持ち込み", "再試", "追試", "ノート", "板書", "質問", "オフィスアワー",
];

/** 好意的な評価語（元の文章にない場合は評価の向きを変えたとみなす） */
const PRAISE_TERMS = [
  "分かりやすい", "わかりやすい", "分かりやすかった", "わかりやすかった", "丁寧", "素晴らしい", "すばらしい", "おすすめ", "オススメ",
  "面白い", "面白かった", "おもしろい", "楽しい", "楽しかった", "満足", "良かった", "よかった", "良い授業", "最高", "優しい",
  "やさしい", "親切", "充実", "有意義", "勉強になった", "ためになった", "熱心", "感謝",
];

export type RevisionProblem =
  | "EMPTY_OR_UNCHANGED"
  | "TOO_LONG"
  | "LOW_OVERLAP"
  | "NEW_NUMBER"
  | "NEW_FACT_TERM"
  | "NEW_PRAISE"
  | "CONTAINS_PERSONAL_INFORMATION"
  | "STILL_FLAGGED";

function bigrams(s: string): Set<string> {
  const a = Array.from(s);
  const out = new Set<string>();
  for (let i = 0; i + 1 < a.length; i++) out.add(a[i]! + a[i + 1]!);
  return out;
}

export function checkRevision(original: string, revision: string): { ok: boolean; problems: RevisionProblem[] } {
  const o = toDetectionText(original);
  const r = toDetectionText(revision);
  const problems: RevisionProblem[] = [];
  if (!r.compact || r.compact === o.compact) problems.push("EMPTY_OR_UNCHANGED");
  const len = countGraphemes(r.display);
  if (len > COMMENT_MAX_LENGTH || len > Math.max(countGraphemes(o.display) * 1.5, countGraphemes(o.display) + 60)) {
    problems.push("TOO_LONG");
  }
  const ob = bigrams(o.compact);
  const rb = bigrams(r.compact);
  const inter = [...rb].filter((x) => ob.has(x)).length;
  // 修正案の 2 文字組のうち元の文章にもあるものの割合。長い文章で「問題の箇所以外まで書き換えた」案を落とす。
  // 短い文章（人格攻撃の一文など）は書き換え後の重なりが本質的に小さいため免除し、他の検査（数字・事実語・称賛語）に任せる
  if (countGraphemes(o.display) >= 40 && rb.size >= 6 && inter / rb.size < 0.35) problems.push("LOW_OVERLAP");
  const nums = (s: string) => new Set(s.match(/\d+(?:\.\d+)?/g) ?? []);
  const on = nums(o.display);
  if ([...nums(r.display)].some((n) => !on.has(n))) problems.push("NEW_NUMBER");
  const has = (t: ReturnType<typeof toDetectionText>, w: string) => t.folded.includes(toDetectionText(w).folded);
  if (FACT_TERMS.some((w) => has(r, w) && !has(o, w))) problems.push("NEW_FACT_TERM");
  if (PRAISE_TERMS.some((w) => has(r, w) && !has(o, w))) problems.push("NEW_PRAISE");
  if (detectPersonalInformation(r.display).length > 0) problems.push("CONTAINS_PERSONAL_INFORMATION");
  if (detectRuleBased(r.display).findings.some((f) => f.category === "HARASSMENT" || f.category === "PROMPT_INJECTION")) {
    problems.push("STILL_FLAGGED");
  }
  return { ok: problems.length === 0, problems };
}
