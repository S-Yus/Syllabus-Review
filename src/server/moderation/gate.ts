import rateLimits from "@config/rate-limits.json";
import { normalizeComment } from "@/features/reviews/text";
import type { ModerationCategory, ModerationDecision, ModerationOutcome, ModerationSeverity, ModerationSource } from "@/features/moderation/types";
import { CATEGORY_LABELS } from "@/features/moderation/types";
import { getEnv } from "@/lib/config/env";
import { hmacHex } from "@/lib/crypto";
import { AppError, Errors } from "@/lib/errors";
import { withRedis } from "@/server/redis/client";
import { RedisKeys, TTL } from "@/server/redis/keys";
import { consumeRateLimits } from "@/server/redis/rate-limit";
import type { SessionData } from "@/server/services/session-service";
import { moderateComment, recordUserChoice } from "./service";

/**
 * 投稿前監査と投稿時の強制。
 * - 投稿前 API（/api/reviews/moderate-comment）の結果を「セッションID＋正規化本文」の HMAC をキーに判定だけ Redis に短時間保持する。
 *   本文・引用・修正案は保持しない。
 * - 投稿・編集時は同じキーで結果を引き、なければその場で監査する（クライアントが投稿前 API を飛ばしても回避できない）。
 * - 監査結果は品質スコア・構造化データの扱いを変えない。自由記述の公開状態だけに影響する。
 */

/** 保存・キャッシュする判定（本文に由来する文字列を含めない） */
export interface ModerationVerdict {
  decision: ModerationDecision;
  source: ModerationSource;
  categories: ModerationCategory[];
  severity: ModerationSeverity;
  canRequestHumanReview: boolean;
  autoApprovable: boolean;
  modelName: string | null;
  modelRevision: string | null;
  promptVersion: string;
  policyVersion: string;
  rulesVersion: string;
}

function verdictOf(o: ModerationOutcome): ModerationVerdict {
  return {
    decision: o.decision,
    source: o.source,
    categories: o.categories,
    severity: o.severity,
    canRequestHumanReview: o.canRequestHumanReview,
    autoApprovable: o.autoApprovable,
    modelName: o.versions.model?.name ?? null,
    modelRevision: o.versions.model?.revision || null,
    promptVersion: o.versions.promptVersion,
    policyVersion: o.versions.policyVersion,
    rulesVersion: o.versions.rulesVersion,
  };
}

function cacheKey(sid: string, normalizedText: string): string {
  const digest = hmacHex(getEnv().SESSION_HMAC_SECRET, "comment-moderation-v1", [sid, normalizedText]).slice(0, 40);
  return RedisKeys.moderationResult(digest);
}

async function readCached(sid: string, normalizedText: string): Promise<ModerationVerdict | null> {
  const raw = await withRedis((r) => r.get(cacheKey(sid, normalizedText))).catch(() => null);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as ModerationVerdict;
  } catch {
    return null;
  }
}

async function writeCached(sid: string, normalizedText: string, v: ModerationVerdict): Promise<void> {
  // UNAVAILABLE / DISABLED は保持しない（復旧後に再監査させる）
  if (v.source !== "LLM" && v.source !== "RULES") return;
  await withRedis((r) => r.set(cacheKey(sid, normalizedText), JSON.stringify(v), "EX", TTL.moderationResultSeconds)).catch(() => undefined);
}

/** 投稿前 API の応答（画面表示用。引用・修正案は応答にのみ含め、保存しない） */
export interface PrecheckResponse {
  decision: ModerationDecision;
  categories: { code: ModerationCategory; label: string }[];
  violations: { category: ModerationCategory; label: string; quote: string; reason: string }[];
  suggestedRevision: string | null;
  canRequestHumanReview: boolean;
  /** true のとき、このままでは投稿できない（修正するか管理者確認を求める） */
  mustRevise: boolean;
  messages: string[];
  checkedBy: "LLM" | "RULES" | "UNAVAILABLE" | "DISABLED";
}

export async function precheckComment(session: SessionData, comment: string): Promise<PrecheckResponse> {
  const limit = await consumeRateLimits([{ scope: "commentcheck", subject: session.sid, rules: rateLimits.commentCheck.perSession }]);
  if (!limit.allowed) throw Errors.rateLimited(limit.retryAfterSeconds);
  const run = await moderateComment(comment);
  const o = run.outcome;
  await writeCached(session.sid, run.normalizedText, verdictOf(o));
  return {
    decision: o.decision,
    categories: o.categories.map((c) => ({ code: c, label: CATEGORY_LABELS[c] })),
    violations: o.violations.map((v) => ({ category: v.category, label: CATEGORY_LABELS[v.category], quote: v.quote, reason: v.reason })),
    suggestedRevision: o.suggestedRevision,
    canRequestHumanReview: o.canRequestHumanReview,
    mustRevise: o.decision === "BLOCK" || o.decision === "REQUEST_REVISION",
    messages: o.messages,
    checkedBy: o.source,
  };
}

export interface GateResult {
  verdict: ModerationVerdict;
  humanReviewRequested: boolean;
  /** 自由記述を必ず管理者確認に回す */
  holdComment: boolean;
}

/**
 * 投稿・編集時の強制。修正が必要なのに投稿者が管理者確認を求めていなければ 422。
 * 決定論的な個人情報（source=RULES の BLOCK）は管理者確認でも通さない。
 */
export async function enforceCommentModeration(session: SessionData, comment: string, humanReviewRequested: boolean): Promise<GateResult> {
  const text = normalizeComment(comment).text;
  let verdict = await readCached(session.sid, text);
  if (!verdict) {
    const run = await moderateComment(comment);
    verdict = verdictOf(run.outcome);
    await writeCached(session.sid, run.normalizedText, verdict);
  }
  const mustRevise = verdict.decision === "BLOCK" || verdict.decision === "REQUEST_REVISION";
  if (mustRevise) {
    if (!verdict.canRequestHumanReview) {
      throw new AppError("COMMENT_BLOCKED", 422, "自由記述に個人情報・連絡先などが含まれている可能性があります。該当する箇所を削除してから投稿してください。", {
        decision: verdict.decision,
        categories: verdict.categories,
      });
    }
    if (!humanReviewRequested) {
      throw new AppError("COMMENT_REVISION_REQUIRED", 422, "自由記述の表現を見直すか、管理者の確認を依頼してください。", {
        decision: verdict.decision,
        categories: verdict.categories,
      });
    }
    await recordUserChoice("REQUESTED_HUMAN_REVIEW");
  }
  const holdComment = !(verdict.decision === "ALLOW" && verdict.source === "LLM" && verdict.autoApprovable);
  return { verdict, humanReviewRequested: mustRevise && humanReviewRequested, holdComment };
}

/** comment_moderations に保存する値（本文・引用・修正案を含めない） */
export function moderationRecord(g: GateResult) {
  const v = g.verdict;
  return {
    decision: v.decision,
    source: v.source,
    categories: v.categories,
    severity: v.severity,
    modelName: v.modelName,
    modelRevision: v.modelRevision,
    promptVersion: v.promptVersion,
    policyVersion: v.policyVersion,
    rulesVersion: v.rulesVersion,
    humanReviewRequested: g.humanReviewRequested,
  };
}
