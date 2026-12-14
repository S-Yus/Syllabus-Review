import { normalizeComment } from "@/features/reviews/text";
import { detectPersonalInformation } from "@/features/moderation/pii";
import { decideModeration, MODERATION_POLICY_VERSION, type LlmResult } from "@/features/moderation/policy";
import { OUTPUT_JSON_SCHEMA, PROMPT_VERSION, SYSTEM_PROMPT, buildUserMessage } from "@/features/moderation/prompt";
import { RULES_DETECTOR_VERSION, detectRuleBased } from "@/features/moderation/rules";
import type { ModelIdentity, ModerationOutcome } from "@/features/moderation/types";
import { validateModerationOutput } from "@/features/moderation/validator";
import { getEnv } from "@/lib/config/env";
import { jstDateString } from "@/lib/dates";
import { logger } from "@/server/logger";
import { withRedis } from "@/server/redis/client";
import { RedisKeys, TTL } from "@/server/redis/keys";
import { getSetting, setSetting } from "@/server/repositories/settings-repository";
import { MockModerationProvider } from "./providers/mock";
import { OllamaProvider } from "./providers/ollama";
import { OpenAICompatibleLocalProvider } from "./providers/openai-compatible";
import { ProviderError, type ModerationProvider } from "./providers/types";
import { CircuitBreaker, ModerationQueue, QueueFullError } from "./resilience";

/**
 * SemanticModerationService：自由記述の投稿前監査のオーケストレーション。
 * 1. PersonalInformationDetector（決定論的）→ 明確な個人情報があれば LLM に送らず修正を求める
 * 2. RuleBasedContentDetector（決定論的・非ブロック）
 * 3. 停止スイッチ・Circuit Breaker・有界キュー・タイムアウト・再試行上限のもとで ModerationProvider を呼ぶ
 * 4. ModerationResultValidator で検証 → ModerationPolicyEngine が最終判定
 * LLM に送るのは正規化した本文とガイドラインのみ。本文・プロンプト・出力はログ・DB・Redis に保存しない。
 * 統計は日別の件数（判定・出どころ・失敗種別・カテゴリ・遅延の区分）だけを Redis に集計する。
 */

export const MODERATION_SETTING_KEY = "moderation_llm_enabled";

let provider: ModerationProvider | null | undefined;
let breaker: CircuitBreaker | null = null;
let queue: ModerationQueue | null = null;

function modelIdentity(kind: string): ModelIdentity {
  const env = getEnv();
  return {
    provider: kind,
    name: env.MODERATION_LLM_MODEL,
    revision: env.MODERATION_LLM_MODEL_REVISION,
    quantization: env.MODERATION_LLM_QUANTIZATION,
    sha256: env.MODERATION_LLM_MODEL_SHA256,
  };
}

export function getModerationProvider(): ModerationProvider | null {
  if (provider !== undefined) return provider;
  const env = getEnv();
  switch (env.MODERATION_LLM_PROVIDER) {
    case "openai_compatible":
      provider = new OpenAICompatibleLocalProvider({
        baseUrl: env.MODERATION_LLM_URL,
        apiKey: env.MODERATION_LLM_API_KEY,
        model: env.MODERATION_LLM_MODEL,
        identity: modelIdentity("openai_compatible"),
        responseFormat: env.MODERATION_LLM_RESPONSE_FORMAT,
      });
      break;
    case "ollama":
      provider = new OllamaProvider({
        baseUrl: env.MODERATION_LLM_URL,
        apiKey: env.MODERATION_LLM_API_KEY,
        model: env.MODERATION_LLM_MODEL,
        identity: modelIdentity("ollama"),
        noThink: env.MODERATION_LLM_NO_THINK,
      });
      break;
    case "mock":
      provider = new MockModerationProvider();
      break;
    default:
      provider = null;
  }
  breaker = new CircuitBreaker(env.MODERATION_LLM_BREAKER_THRESHOLD, env.MODERATION_LLM_BREAKER_COOLDOWN_MS);
  queue = new ModerationQueue(env.MODERATION_LLM_MAX_CONCURRENCY, env.MODERATION_LLM_QUEUE_SIZE);
  return provider;
}

/** テスト専用 */
export function resetModerationForTests(p?: ModerationProvider | null): void {
  provider = p === undefined ? undefined : p;
  breaker = null;
  queue = null;
  enabledCache = null;
  if (p !== undefined) {
    const env = getEnv();
    breaker = new CircuitBreaker(env.MODERATION_LLM_BREAKER_THRESHOLD, env.MODERATION_LLM_BREAKER_COOLDOWN_MS);
    queue = new ModerationQueue(env.MODERATION_LLM_MAX_CONCURRENCY, env.MODERATION_LLM_QUEUE_SIZE);
  }
}

let enabledCache: { value: boolean; at: number } | null = null;

/** 運営者の停止スイッチ（既定は有効）。DB 障害時は安全側（停止扱い＝全件管理者審査） */
export async function isLlmModerationEnabled(): Promise<boolean> {
  if (enabledCache && Date.now() - enabledCache.at < 5000) return enabledCache.value;
  let value = false;
  try {
    value = await getSetting<boolean>(MODERATION_SETTING_KEY, true);
  } catch {
    value = false;
  }
  enabledCache = { value, at: Date.now() };
  return value;
}

export async function setLlmModerationEnabled(enabled: boolean): Promise<void> {
  await setSetting(MODERATION_SETTING_KEY, enabled);
  enabledCache = null;
}

export interface ModerationRun {
  outcome: ModerationOutcome;
  /** 送信した正規化済み本文（呼び出し側の照合用。保存しない） */
  normalizedText: string;
  latencyMs: number;
  attempts: number;
  failure: string | null;
}

async function callLlm(text: string): Promise<{ result: LlmResult; attempts: number; failure: string | null }> {
  const p = getModerationProvider();
  const env = getEnv();
  if (!p) return { result: { status: "disabled", model: null }, attempts: 0, failure: null };
  const model = p.identity();
  if (!(await isLlmModerationEnabled())) return { result: { status: "disabled", model }, attempts: 0, failure: "KILL_SWITCH" };
  if (!breaker!.tryPass()) return { result: { status: "unavailable", reason: "CIRCUIT_OPEN", model }, attempts: 0, failure: "CIRCUIT_OPEN" };

  // キュー待ちを含めた全体の締め切り（投稿の応答を長時間止めない）
  const overall = AbortSignal.timeout(env.MODERATION_LLM_TIMEOUT_MS * (env.MODERATION_LLM_RETRIES + 1) + 2000);
  let attempts = 0;
  let failure: string | null = null;
  try {
    return await queue!.run(async () => {
      for (let i = 0; i <= env.MODERATION_LLM_RETRIES; i++) {
        attempts++;
        try {
          const raw = await p.complete({
            system: SYSTEM_PROMPT,
            user: buildUserMessage(text, env.MODERATION_LLM_NO_THINK),
            schema: OUTPUT_JSON_SCHEMA,
            maxTokens: env.MODERATION_LLM_MAX_OUTPUT_TOKENS,
            signal: AbortSignal.any([overall, AbortSignal.timeout(env.MODERATION_LLM_TIMEOUT_MS)]),
          });
          const v = validateModerationOutput(raw, text);
          if (v.ok) {
            breaker!.success();
            return { result: { status: "ok", output: v.output, model } as LlmResult, attempts, failure: null };
          }
          failure = v.failure;
        } catch (e) {
          failure = e instanceof ProviderError ? e.kind : "TIMEOUT";
          // タイムアウト・接続不可は再試行しても負荷を増やすだけなので打ち切る
          if (failure === "TIMEOUT" || failure === "NETWORK") break;
        }
      }
      breaker!.failure();
      return { result: { status: "unavailable", reason: failure ?? "UNKNOWN", model } as LlmResult, attempts, failure };
    }, overall);
  } catch (e) {
    if (e instanceof QueueFullError) return { result: { status: "unavailable", reason: "QUEUE_FULL", model }, attempts, failure: "QUEUE_FULL" };
    breaker!.failure();
    return { result: { status: "unavailable", reason: "TIMEOUT", model }, attempts, failure: "TIMEOUT" };
  }
}

export async function moderateComment(comment: string): Promise<ModerationRun> {
  const started = Date.now();
  const text = normalizeComment(comment).text;
  const pii = detectPersonalInformation(text);
  const rules = detectRuleBased(comment).findings;
  let llm: LlmResult | null = null;
  let attempts = 0;
  let failure: string | null = null;
  if (!pii.some((f) => f.blocking)) {
    const r = await callLlm(text);
    llm = r.result;
    attempts = r.attempts;
    failure = r.failure;
  }
  const outcome = decideModeration({ text, pii, rules, llm });
  const latencyMs = Date.now() - started;
  await recordStats(outcome, failure, latencyMs, attempts > 0).catch(() => undefined);
  if (failure && failure !== "KILL_SWITCH") logger.warn("moderation.llm_unavailable", { code: failure, component: "moderation" });
  return { outcome, normalizedText: text, latencyMs, attempts, failure };
}

// --- 集計（投稿・投稿者と結び付かない日別件数のみ） ---------------------------------

const STATS_TTL_SECONDS = TTL.moderationStatsSeconds;
const statsKey = RedisKeys.moderationStats;

function latencyBucket(ms: number): string {
  if (ms < 1000) return "lt1s";
  if (ms < 3000) return "lt3s";
  if (ms < 10000) return "lt10s";
  if (ms < 30000) return "lt30s";
  return "ge30s";
}

async function recordStats(o: ModerationOutcome, failure: string | null, latencyMs: number, calledLlm: boolean) {
  const key = statsKey(jstDateString(new Date()));
  await withRedis((r) => {
    const m = r.multi().hincrby(key, "total", 1).hincrby(key, `decision:${o.decision}`, 1).hincrby(key, `source:${o.source}`, 1);
    for (const c of o.categories) m.hincrby(key, `category:${c}`, 1);
    if (failure) m.hincrby(key, `failure:${failure}`, 1);
    if (calledLlm) m.hincrby(key, `latency:${latencyBucket(latencyMs)}`, 1);
    return m.expire(key, STATS_TTL_SECONDS).exec();
  });
}

export async function recordUserChoice(choice: "APPLIED_SUGGESTION" | "REQUESTED_HUMAN_REVIEW"): Promise<void> {
  const key = statsKey(jstDateString(new Date()));
  await withRedis((r) => r.multi().hincrby(key, `choice:${choice}`, 1).expire(key, STATS_TTL_SECONDS).exec()).catch(() => undefined);
}

export async function moderationDailyStats(days = 7): Promise<{ date: string; counts: Record<string, number> }[]> {
  const out: { date: string; counts: Record<string, number> }[] = [];
  for (let i = 0; i < days; i++) {
    const date = jstDateString(new Date(Date.now() - i * 86400000));
    const h = await withRedis((r) => r.hgetall(statsKey(date))).catch(() => ({}) as Record<string, string>);
    out.push({ date, counts: Object.fromEntries(Object.entries(h).map(([k, v]) => [k, Number(v)])) });
  }
  return out;
}

let healthCache: { ok: boolean; at: number } | null = null;

export async function moderationStatus() {
  const p = getModerationProvider();
  const env = getEnv();
  let healthy: boolean | null = null;
  if (p) {
    if (!healthCache || Date.now() - healthCache.at > 10000) {
      healthCache = { ok: await p.health(AbortSignal.timeout(3000)), at: Date.now() };
    }
    healthy = healthCache.ok;
  }
  return {
    provider: env.MODERATION_LLM_PROVIDER,
    configured: !!p,
    enabled: await isLlmModerationEnabled(),
    healthy,
    model: p ? p.identity() : null,
    versions: { policy: MODERATION_POLICY_VERSION, prompt: PROMPT_VERSION, rules: RULES_DETECTOR_VERSION },
    breaker: breaker?.snapshot() ?? null,
    queue: queue?.snapshot() ?? null,
    limits: {
      timeoutMs: env.MODERATION_LLM_TIMEOUT_MS,
      maxConcurrency: env.MODERATION_LLM_MAX_CONCURRENCY,
      queueSize: env.MODERATION_LLM_QUEUE_SIZE,
      maxOutputTokens: env.MODERATION_LLM_MAX_OUTPUT_TOKENS,
      retries: env.MODERATION_LLM_RETRIES,
    },
  };
}
