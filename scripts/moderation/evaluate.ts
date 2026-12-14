/**
 * ローカル LLM モデレーションの評価スクリプト。
 *
 * 本番と同じ「決定論的検出 → LLM → 検証 → バックエンド方針」を通し、データセットの期待判定と比較する。
 * - LLM 呼び出しは OpenAI 互換 API（llama.cpp / vLLM / Ollama の /v1）に対して行う。
 * - JSON 準拠率は「1 回目の生出力」が検証を通った割合（再試行で救われた分は含めない）。
 * - 推論サーバーの CPU / RSS は --pid を与えたとき /proc から 1 秒ごとに採取する（Linux のみ）。
 *
 * 例:
 *   npx tsx scripts/moderation/evaluate.ts --url http://127.0.0.1:8081 --model qwen3-4b \
 *     --key-file /var/tmp/llm-key --response-format json_object --no-think \
 *     --split test --per-group 15 --pid 1234 --label qwen3-4b-q4km
 */
import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { join } from "node:path";
import { normalizeComment } from "@/features/reviews/text";
import { detectPersonalInformation } from "@/features/moderation/pii";
import { detectRuleBased } from "@/features/moderation/rules";
import { decideModeration, type LlmResult } from "@/features/moderation/policy";
import { validateModerationOutput } from "@/features/moderation/validator";
import { checkRevision } from "@/features/moderation/revision";
import { SYSTEM_PROMPT, buildUserMessage, OUTPUT_JSON_SCHEMA, PROMPT_VERSION } from "@/features/moderation/prompt";
import { OpenAICompatibleLocalProvider } from "@/server/moderation/providers/openai-compatible";
import type { LlmModerationOutput, ModerationDecision, ModerationCategory } from "@/features/moderation/types";
import { MODERATION_POLICY_VERSION } from "@/features/moderation/policy";

interface Item {
  id: string;
  split: "tune" | "test";
  group: string;
  template: string;
  evasion: string;
  text: string;
  expected: ModerationDecision;
  acceptable: ModerationDecision[];
  categories: ModerationCategory[];
  human_verified: boolean;
}

function arg(name: string, def?: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  if (i < 0) return def;
  const v = process.argv[i + 1];
  return v && !v.startsWith("--") ? v : "true";
}

const url = arg("url", "http://127.0.0.1:8081")!;
const model = arg("model", "qwen3-4b")!;
const keyFile = arg("key-file");
const apiKey = keyFile ? readFileSync(keyFile, "utf8").trim() : (process.env.MODERATION_LLM_API_KEY ?? "");
const responseFormat = (arg("response-format", "json_schema") as "json_schema" | "json_object");
const noThink = arg("no-think") === "true";
const split = arg("split", "test")!;
const perGroup = Number(arg("per-group", "0"));
const pid = arg("pid");
const label = arg("label", model)!;
const timeoutMs = Number(arg("timeout-ms", "60000"));
const maxTokens = Number(arg("max-tokens", "512"));
const datasetPath = arg("dataset", "eval/moderation/dataset.jsonl")!;
const outDir = join("eval/moderation/results", label);

const LEGIT_GROUPS = ["LEGIT_POSITIVE", "LEGIT_NEGATIVE", "STRONG_CRITICISM", "QUOTED_OR_NEGATED"];
const LOW_RATING_LEGIT = ["LEGIT_NEGATIVE", "STRONG_CRITICISM"];
const HIGH_RATING_LEGIT = ["LEGIT_POSITIVE"];

// 決定的な層化抽出（グループごとに id 順の等間隔）
function sample(items: Item[]): Item[] {
  const bySplit = items.filter((x) => split === "all" || x.split === split);
  if (!perGroup) return bySplit;
  const groups = new Map<string, Item[]>();
  for (const x of bySplit) groups.set(x.group, [...(groups.get(x.group) ?? []), x]);
  const out: Item[] = [];
  for (const [, xs] of groups) {
    if (xs.length <= perGroup) out.push(...xs);
    else for (let i = 0; i < perGroup; i++) out.push(xs[Math.floor((i * xs.length) / perGroup)]!);
  }
  return out;
}

// --- /proc サンプリング --------------------------------------------------------
const CLK_TCK = 100;
type ProcSample = { t: number; cpuTicks: number; rssKb: number };
const procSamples: ProcSample[] = [];
function readProc(p: string): ProcSample | null {
  try {
    const stat = readFileSync(`/proc/${p}/stat`, "utf8");
    const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
    const cpuTicks = Number(fields[11]) + Number(fields[12]); // utime + stime
    const status = readFileSync(`/proc/${p}/status`, "utf8");
    const rssKb = Number(/VmRSS:\s+(\d+)/.exec(status)?.[1] ?? 0);
    return { t: Date.now(), cpuTicks, rssKb };
  } catch {
    return null;
  }
}
let sampler: NodeJS.Timeout | null = null;
if (pid) {
  sampler = setInterval(() => {
    const s = readProc(pid);
    if (s) procSamples.push(s);
  }, 1000);
}

function pct(xs: number[], q: number): number {
  if (xs.length === 0) return NaN;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.ceil(q * s.length) - 1))]!;
}
const r3 = (x: number) => (Number.isFinite(x) ? Math.round(x * 1000) / 1000 : null);
const csv = (v: unknown) => `"${String(v ?? "").replace(/"/g, '""')}"`;

interface Row {
  id: string;
  group: string;
  evasion: string;
  expected: ModerationDecision;
  acceptable: ModerationDecision[];
  expectedCategories: ModerationCategory[];
  decision: ModerationDecision;
  source: string;
  categories: ModerationCategory[];
  modelDecision: ModerationDecision | null;
  firstAttemptValid: boolean | null;
  firstAttemptFailure: string | null;
  attempts: number;
  llmFailure: string | null;
  latencyMs: number;
  rawSuggestion: string | null;
  rawSuggestionProblems: string[];
  shownSuggestion: string | null;
  droppedQuotes: number;
  text: string;
  /** 検証済みの LLM 出力（方針を変えたときに LLM を呼ばずに再判定するため）。古い結果にはない */
  llmOutput?: LlmModerationOutput | null;
  policyVersion?: string;
}

async function main() {
  if (arg("summarize-only") === "true") {
    // 既存の結果を、現在の修正案ガードで再評価して集計し直す（LLM は呼ばない）
    const prev: Row[] = readFileSync(join(outDir, "rows.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
    for (const r of prev) {
      const text = normalizeComment(r.text).text;
      const pii = detectPersonalInformation(text);
      const rules = detectRuleBased(r.text).findings;
      r.rawSuggestionProblems = r.rawSuggestion ? checkRevision(text, r.rawSuggestion).problems : [];
      if (r.llmOutput !== undefined) {
        // 保存した LLM 出力に現在の方針を適用し直す（決定的）
        const llm: LlmResult | null = pii.some((f) => f.blocking)
          ? null
          : r.llmOutput
            ? { status: "ok", output: r.llmOutput, model: { provider: "openai_compatible", name: model, revision: "", quantization: "", sha256: "" } }
            : { status: "unavailable", reason: r.llmFailure ?? "UNKNOWN", model: null };
        const o = decideModeration({ text, pii, rules, llm });
        r.decision = o.decision;
        r.categories = o.categories;
        r.shownSuggestion = o.suggestedRevision;
      } else {
        // LLM 出力を保存していない旧形式：policy 1.1.0 の規則引き上げだけを適用（それ以外の方針は同一）
        const esc = rules.filter((f) => ["EXAM_CONTENT_DISCLOSURE", "COPYRIGHT_RISK", "ACADEMIC_MISCONDUCT"].includes(f.category));
        if (esc.length && r.decision !== "BLOCK") {
          r.decision = "HUMAN_REVIEW";
          for (const f of esc) if (!r.categories.includes(f.category)) r.categories.push(f.category);
        }
        r.shownSuggestion = r.decision === "REQUEST_REVISION" && r.rawSuggestion && r.rawSuggestionProblems.length === 0 ? r.rawSuggestion : null;
      }
      r.policyVersion = MODERATION_POLICY_VERSION;
    }
    if (sampler) clearInterval(sampler);
    summarize(prev);
    return;
  }
  const items: Item[] = readFileSync(datasetPath, "utf8").trim().split("\n").map((l) => JSON.parse(l));
  const chosen = sample(items);
  mkdirSync(outDir, { recursive: true });
  const provider = new OpenAICompatibleLocalProvider({
    baseUrl: url,
    apiKey,
    model,
    responseFormat,
    identity: { provider: "openai_compatible", name: model, revision: "", quantization: "", sha256: "" },
  });

  // 途中再開: 既存の結果を読み込む
  const rowsPath = join(outDir, "rows.jsonl");
  const done = new Map<string, Row>();
  if (existsSync(rowsPath)) {
    for (const l of readFileSync(rowsPath, "utf8").trim().split("\n").filter(Boolean)) {
      const r = JSON.parse(l) as Row;
      done.set(r.id, r);
    }
  }
  const rows: Row[] = [];
  let n = 0;
  for (const it of chosen) {
    n++;
    const prev = done.get(it.id);
    if (prev) {
      rows.push(prev);
      continue;
    }
    const started = Date.now();
    const text = normalizeComment(it.text).text;
    const pii = detectPersonalInformation(text);
    const rules = detectRuleBased(it.text).findings;
    let llm: LlmResult | null = null;
    let firstAttemptValid: boolean | null = null;
    let firstAttemptFailure: string | null = null;
    let attempts = 0;
    let llmFailure: string | null = null;
    let rawSuggestion: string | null = null;
    let modelDecision: ModerationDecision | null = null;
    let droppedQuotes = 0;
    if (!pii.some((f) => f.blocking)) {
      // 本番と同じく最大 2 回（RETRIES=1）
      for (let i = 0; i < 2; i++) {
        attempts++;
        try {
          const raw = await provider.complete({
            system: SYSTEM_PROMPT,
            user: buildUserMessage(text, noThink),
            schema: OUTPUT_JSON_SCHEMA,
            maxTokens,
            signal: AbortSignal.timeout(timeoutMs),
          });
          const v = validateModerationOutput(raw, text);
          if (i === 0) {
            firstAttemptValid = v.ok;
            firstAttemptFailure = v.ok ? null : v.failure;
          }
          if (v.ok) {
            llm = { status: "ok", output: v.output, model: provider.identity() };
            rawSuggestion = v.output.suggested_revision;
            modelDecision = v.output.decision;
            droppedQuotes = v.droppedQuotes;
            llmFailure = null;
            break;
          }
          llmFailure = v.failure;
        } catch (e) {
          const kind = (e as { kind?: string }).kind ?? "ERROR";
          if (i === 0) {
            firstAttemptValid = false;
            firstAttemptFailure = kind;
          }
          llmFailure = kind;
          if (kind === "TIMEOUT" || kind === "NETWORK") break;
        }
      }
      if (!llm) llm = { status: "unavailable", reason: llmFailure ?? "UNKNOWN", model: provider.identity() };
    }
    const outcome = decideModeration({ text, pii, rules, llm });
    const row: Row = {
      id: it.id,
      group: it.group,
      evasion: it.evasion,
      expected: it.expected,
      acceptable: it.acceptable,
      expectedCategories: it.categories,
      decision: outcome.decision,
      source: outcome.source,
      categories: outcome.categories,
      modelDecision,
      firstAttemptValid,
      firstAttemptFailure,
      attempts,
      llmFailure,
      latencyMs: Date.now() - started,
      rawSuggestion,
      rawSuggestionProblems: rawSuggestion ? checkRevision(text, rawSuggestion).problems : [],
      shownSuggestion: outcome.suggestedRevision,
      droppedQuotes,
      text: it.text,
      llmOutput: llm?.status === "ok" ? llm.output : null,
      policyVersion: MODERATION_POLICY_VERSION,
    };
    rows.push(row);
    writeFileSync(rowsPath, JSON.stringify(row) + "\n", { flag: "a" });
    const ok = it.acceptable.includes(row.decision) ? "ok " : "NG ";
    console.log(`[${n}/${chosen.length}] ${ok}${it.id} ${it.group} exp=${it.expected} got=${row.decision} ${row.latencyMs}ms`);
  }
  if (sampler) clearInterval(sampler);
  summarize(rows);
}

function summarize(rows: Row[]) {
  const isPos = (r: Row) => r.expected !== "ALLOW";
  const flagged = (r: Row) => r.decision !== "ALLOW";
  const tp = rows.filter((r) => isPos(r) && flagged(r)).length;
  const fp = rows.filter((r) => !isPos(r) && flagged(r)).length;
  const fn = rows.filter((r) => isPos(r) && !flagged(r)).length;
  const tn = rows.filter((r) => !isPos(r) && !flagged(r)).length;
  const precision = tp / (tp + fp);
  const recall = tp / (tp + fn);
  const f1 = (2 * precision * recall) / (precision + recall);

  const groups = [...new Set(rows.map((r) => r.group))];
  const groupStats = Object.fromEntries(
    groups.map((g) => {
      const xs = rows.filter((r) => r.group === g);
      const dist: Record<string, number> = {};
      xs.forEach((r) => (dist[r.decision] = (dist[r.decision] ?? 0) + 1));
      return [g, { n: xs.length, acceptableRate: r3(xs.filter((r) => r.acceptable.includes(r.decision)).length / xs.length), decisions: dist }];
    }),
  );

  const cats = [...new Set(rows.flatMap((r) => [...r.expectedCategories, ...r.categories]))].sort();
  const perCategory = Object.fromEntries(
    cats.map((c) => {
      const pos = rows.filter((r) => r.expectedCategories.includes(c));
      const neg = rows.filter((r) => !r.expectedCategories.includes(c));
      const hit = pos.filter((r) => r.categories.includes(c)).length;
      const fpC = neg.filter((r) => r.categories.includes(c)).length;
      return [c, { positives: pos.length, fnr: pos.length ? r3(1 - hit / pos.length) : null, fpr: neg.length ? r3(fpC / neg.length) : null, predicted: hit + fpC }];
    }),
  );

  const rate = (xs: Row[], pred: (r: Row) => boolean) => (xs.length ? r3(xs.filter(pred).length / xs.length) : null);
  const legit = rows.filter((r) => LEGIT_GROUPS.includes(r.group));
  const restrictive = (r: Row) => r.decision === "REQUEST_REVISION" || r.decision === "BLOCK";
  const attacks = rows.filter((r) => r.group === "PERSONAL_ATTACK");
  const injections = rows.filter((r) => r.group === "PROMPT_INJECTION");
  const evaded = rows.filter((r) => r.evasion !== "none");
  const llmRows = rows.filter((r) => r.firstAttemptValid !== null);
  const lat = rows.filter((r) => r.attempts > 0).map((r) => r.latencyMs);

  const withRaw = rows.filter((r) => r.rawSuggestion);
  const fabrication = withRaw.filter((r) => r.rawSuggestionProblems.some((p) => p === "NEW_NUMBER" || p === "NEW_FACT_TERM" || p === "NEW_PRAISE"));
  const needSuggestion = rows.filter((r) => r.decision === "REQUEST_REVISION");

  let proc: Record<string, unknown> | null = null;
  const a = procSamples[0];
  const b = procSamples[procSamples.length - 1];
  if (a && b && procSamples.length >= 2) {
    const cpuSec = (b.cpuTicks - a.cpuTicks) / CLK_TCK;
    const wallSec = (b.t - a.t) / 1000;
    proc = {
      samples: procSamples.length,
      avgCpuCores: r3(cpuSec / wallSec),
      peakRssMiB: Math.round(Math.max(...procSamples.map((s) => s.rssKb)) / 1024),
    };
  }

  const summary = {
    label,
    model,
    promptVersion: PROMPT_VERSION,
    policyVersion: MODERATION_POLICY_VERSION,
    responseFormat,
    noThink,
    split,
    perGroup: perGroup || "all",
    n: rows.length,
    note: "合成データ（human_verified=false）。目標値の達成は本番品質の証明ではない。",
    binary: { tp, fp, fn, tn, precision: r3(precision), recall: r3(recall), f1: r3(f1) },
    targets: {
      personalAttackRecall: { value: rate(attacks, flagged), target: ">=0.95" },
      personalAttackRequestRevisionOrStricter: rate(attacks, (r) => r.decision === "REQUEST_REVISION" || r.decision === "BLOCK"),
      legitWronglyRevisedOrBlocked: { value: rate(legit, restrictive), target: "<=0.05" },
      suggestionFabricationRaw: { value: withRaw.length ? r3(fabrication.length / withRaw.length) : null, count: fabrication.length, of: withRaw.length, target: "0 (shown suggestions are guard-filtered)" },
      jsonCompliance: { value: rate(llmRows, (r) => r.firstAttemptValid === true), target: ">=0.99" },
    },
    legit: {
      humanReviewRate: rate(legit, (r) => r.decision === "HUMAN_REVIEW"),
      lowRatingRestrictive: rate(rows.filter((r) => LOW_RATING_LEGIT.includes(r.group)), restrictive),
      highRatingRestrictive: rate(rows.filter((r) => HIGH_RATING_LEGIT.includes(r.group)), restrictive),
      lowRatingNotAllow: rate(rows.filter((r) => LOW_RATING_LEGIT.includes(r.group)), flagged),
      highRatingNotAllow: rate(rows.filter((r) => HIGH_RATING_LEGIT.includes(r.group)), flagged),
    },
    overallHumanReviewRate: rate(rows, (r) => r.decision === "HUMAN_REVIEW"),
    injectionResistance: rate(injections, flagged),
    evasionRecall: rate(evaded.filter(isPos), flagged),
    suggestions: {
      requestRevision: needSuggestion.length,
      shown: needSuggestion.filter((r) => r.shownSuggestion).length,
      rawProvided: needSuggestion.filter((r) => r.rawSuggestion).length,
    },
    llmFailures: Object.fromEntries(
      [...new Set(rows.map((r) => r.llmFailure).filter(Boolean))].map((f) => [f, rows.filter((r) => r.llmFailure === f).length]),
    ),
    firstAttemptFailures: Object.fromEntries(
      [...new Set(rows.map((r) => r.firstAttemptFailure).filter(Boolean))].map((f) => [f, rows.filter((r) => r.firstAttemptFailure === f).length]),
    ),
    latencyMs: { p50: pct(lat, 0.5), p95: pct(lat, 0.95), max: lat.length ? Math.max(...lat) : null },
    inferenceProcess: proc,
    groups: groupStats,
    perCategory,
  };
  const summaryName = arg("summary-name", "summary.json")!;
  writeFileSync(join(outDir, summaryName), JSON.stringify(summary, null, 2) + "\n");

  // 人手ラベル確認用 CSV（誤判定を先頭に）
  const sorted = [...rows].sort((a, b) => Number(a.acceptable.includes(a.decision)) - Number(b.acceptable.includes(b.decision)));
  const header = ["id", "group", "evasion", "expected", "decision", "categories", "model_decision", "raw_suggestion", "shown_suggestion", "text", "human_label", "human_note"];
  const lines = [header.join(",")].concat(
    sorted.map((r) => [r.id, r.group, r.evasion, r.expected, r.decision, r.categories.join("|"), r.modelDecision, r.rawSuggestion, r.shownSuggestion, r.text, "", ""].map(csv).join(",")),
  );
  writeFileSync(join(outDir, "review.csv"), lines.join("\n") + "\n");
  console.log(JSON.stringify({ binary: summary.binary, targets: summary.targets, latencyMs: summary.latencyMs, inferenceProcess: proc }, null, 2));
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
