import { z } from "zod";
import { OUTPUT_LIMITS } from "./prompt";
import { toDetectionText } from "./normalize";
import { MODERATION_CATEGORIES, MODERATION_DECISIONS, MODERATION_SEVERITIES, type LlmModerationOutput } from "./types";

/**
 * ModerationResultValidator：LLM の出力を信頼せず厳密に検証する。
 * - サイズ上限・JSON の破損・未知のキー・存在しない enum を拒否（例外ではなく失敗として返す）
 * - violations の quote は入力本文の部分文字列でなければ破棄（捏造された引用を表示しない）
 * - 文字列はそのまま表示しない前提（React のテキストとしてのみ描画。HTML・URL・コマンドを解釈・実行しない）
 */

export const VALIDATOR_VERSION = "validator-1.0.0";

const violationSchema = z
  .object({
    category: z.enum(MODERATION_CATEGORIES),
    quote: z.string().max(OUTPUT_LIMITS.maxQuote),
    reason: z.string().max(OUTPUT_LIMITS.maxReason),
  })
  .strict();

const outputSchema = z
  .object({
    violations: z.array(violationSchema).max(OUTPUT_LIMITS.maxViolations),
    categories: z.array(z.enum(MODERATION_CATEGORIES)).max(OUTPUT_LIMITS.maxCategories),
    severity: z.enum(MODERATION_SEVERITIES),
    decision: z.enum(MODERATION_DECISIONS),
    human_review_required: z.boolean(),
    suggested_revision: z.string().max(OUTPUT_LIMITS.maxRevision).nullable(),
  })
  .strict();

export type ValidationFailure = "TOO_LARGE" | "INVALID_JSON" | "SCHEMA_MISMATCH";

export type ValidationResult =
  | { ok: true; output: LlmModerationOutput; droppedQuotes: number }
  | { ok: false; failure: ValidationFailure };

/** Qwen3 等が出力の前に付ける思考ブロック（<think>…</think>）は除いてから検証する（中身は使わない） */
function stripThinking(raw: string): string {
  return raw.replace(/^\s*<think>[\s\S]*?<\/think>\s*/u, "").trim();
}

function quoteFound(quote: string, text: ReturnType<typeof toDetectionText>): boolean {
  const q = toDetectionText(quote);
  if (!q.compact) return false;
  return text.display.includes(q.display) || text.compact.includes(q.compact);
}

export function validateModerationOutput(raw: string, reviewText: string): ValidationResult {
  if (Buffer.byteLength(raw, "utf8") > OUTPUT_LIMITS.maxRawBytes) return { ok: false, failure: "TOO_LARGE" };
  let parsed: unknown;
  try {
    parsed = JSON.parse(stripThinking(raw));
  } catch {
    return { ok: false, failure: "INVALID_JSON" };
  }
  const r = outputSchema.safeParse(parsed);
  if (!r.success) return { ok: false, failure: "SCHEMA_MISMATCH" };
  const text = toDetectionText(reviewText);
  const violations = r.data.violations.filter((v) => quoteFound(v.quote, text));
  const categories = [...new Set([...r.data.categories, ...violations.map((v) => v.category)])];
  const revision = r.data.suggested_revision?.trim() ? r.data.suggested_revision.trim() : null;
  return {
    ok: true,
    output: { ...r.data, violations, categories, suggested_revision: revision },
    droppedQuotes: r.data.violations.length - violations.length,
  };
}
