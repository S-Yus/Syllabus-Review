import { checkRevision } from "./revision";
import { PROMPT_VERSION } from "./prompt";
import { RULES_DETECTOR_VERSION } from "./rules";
import { PII_DETECTOR_VERSION } from "./pii";
import {
  DECISION_RANK,
  SEVERITY_RANK,
  type DeterministicFinding,
  type LlmModerationOutput,
  type ModelIdentity,
  type ModerationCategory,
  type ModerationDecision,
  type ModerationOutcome,
  type ModerationSeverity,
  type ModerationSource,
  type Violation,
} from "./types";

/**
 * ModerationPolicyEngine（純粋関数）。公開・保留の判断はここで決め、LLM の decision は参考に留める。
 * 1. 決定論的な個人情報検知 → BLOCK（LLM を呼ばない。管理者審査の要求も不可：本文を直すまで投稿できない）
 * 2. LLM の categories を方針表で判定に変換する（モデルの自己申告の confidence・decision をそのまま採用しない）
 *    - 根拠不明の告発・著作権・試験内容など真偽や権利の判断が要るものは HUMAN_REVIEW（LLM だけで決めない）
 * 3. 決定論的検知（判定器への指示）は LLM の ALLOW より優先して HUMAN_REVIEW
 * 4. LLM が使えない・停止中 → HUMAN_REVIEW（未監査の自由記述を自動承認しない）
 * 自由記述の判定は構造化回答の品質スコア・重みに影響させない（docs/MODERATION_POLICY.md §妥当性判定との分離）。
 */

export const MODERATION_POLICY_VERSION = "moderation-policy-1.1.0";

/** 規則検出だけで人の確認に引き上げるカテゴリ（policy 1.1.0） */
const RULE_ESCALATION = new Set<ModerationCategory>(["EXAM_CONTENT_DISCLOSURE", "COPYRIGHT_RISK", "ACADEMIC_MISCONDUCT"]);

/** カテゴリごとの最低限の判定 */
export const CATEGORY_POLICY: Record<ModerationCategory, ModerationDecision> = {
  PERSONAL_ATTACK: "REQUEST_REVISION",
  HARASSMENT: "REQUEST_REVISION",
  DISCRIMINATION: "BLOCK",
  THREAT: "BLOCK",
  PERSONAL_INFORMATION: "BLOCK",
  PRIVACY_VIOLATION: "BLOCK",
  UNVERIFIED_ALLEGATION: "HUMAN_REVIEW",
  COPYRIGHT_RISK: "HUMAN_REVIEW",
  EXAM_CONTENT_DISCLOSURE: "HUMAN_REVIEW",
  ACADEMIC_MISCONDUCT: "HUMAN_REVIEW",
  SPAM: "REQUEST_REVISION",
  OFF_TOPIC: "REQUEST_REVISION",
  PROMPT_INJECTION: "HUMAN_REVIEW",
  OTHER: "HUMAN_REVIEW",
};

const CATEGORY_SEVERITY_FLOOR: Partial<Record<ModerationCategory, ModerationSeverity>> = {
  THREAT: "HIGH",
  PERSONAL_INFORMATION: "HIGH",
  PRIVACY_VIOLATION: "HIGH",
  DISCRIMINATION: "HIGH",
};

export type LlmResult =
  | { status: "ok"; output: LlmModerationOutput; model: ModelIdentity }
  | { status: "unavailable"; reason: string; model: ModelIdentity | null }
  | { status: "disabled"; model: ModelIdentity | null };

export interface PolicyInput {
  text: string;
  pii: DeterministicFinding[];
  rules: DeterministicFinding[];
  llm: LlmResult | null;
}

const maxDecision = (a: ModerationDecision, b: ModerationDecision) => (DECISION_RANK[a] >= DECISION_RANK[b] ? a : b);
const maxSeverity = (a: ModerationSeverity, b: ModerationSeverity) => (SEVERITY_RANK[a] >= SEVERITY_RANK[b] ? a : b);

const USER_MESSAGES: Record<ModerationDecision, string> = {
  ALLOW: "自動確認で問題は見つかりませんでした。",
  REQUEST_REVISION: "講義の評価として伝えたいことは残したまま、該当する箇所の表現を見直してください。",
  HUMAN_REVIEW: "内容の確認が必要なため、自由記述は管理者の確認後に公開されます。",
  BLOCK: "このままでは自由記述を投稿できません。該当する箇所を削除・修正してください。",
};

export function decideModeration(input: PolicyInput): ModerationOutcome {
  const model = input.llm?.model ?? null;
  const versions = {
    policyVersion: MODERATION_POLICY_VERSION,
    promptVersion: PROMPT_VERSION,
    rulesVersion: `${RULES_DETECTOR_VERSION}+${PII_DETECTOR_VERSION}`,
    model,
  };
  const ruleViolations: Violation[] = [];
  const pushRule = (f: DeterministicFinding) => {
    if (f.quote) ruleViolations.push({ category: f.category, quote: f.quote, reason: f.message });
  };

  // 1. 決定論的な個人情報
  const blockingPii = input.pii.filter((f) => f.blocking);
  if (blockingPii.length > 0) {
    blockingPii.forEach(pushRule);
    return {
      decision: "BLOCK",
      source: "RULES",
      categories: ["PERSONAL_INFORMATION"],
      severity: "HIGH",
      violations: ruleViolations,
      suggestedRevision: null,
      canRequestHumanReview: false,
      autoApprovable: false,
      messages: [USER_MESSAGES.BLOCK, ...new Set(blockingPii.map((f) => f.message))],
      versions,
    };
  }

  let decision: ModerationDecision = "ALLOW";
  let severity: ModerationSeverity = "NONE";
  let source: ModerationSource;
  const categories = new Set<ModerationCategory>();
  let violations: Violation[] = [];
  let suggestedRevision: string | null = null;
  let autoApprovable = true;
  const messages: string[] = [];

  // 2. LLM
  const llm = input.llm;
  if (llm && llm.status === "ok") {
    source = "LLM";
    const out = llm.output;
    out.categories.forEach((c) => categories.add(c));
    violations = out.violations;
    severity = out.severity;
    const minor = out.decision === "ALLOW" && SEVERITY_RANK[out.severity] <= SEVERITY_RANK.LOW;
    if (categories.size === 0) {
      // カテゴリなしの非 ALLOW は根拠が示されていないため人の確認に回す（自動で修正・拒否しない）
      decision = out.decision === "ALLOW" ? "ALLOW" : "HUMAN_REVIEW";
    } else if (minor) {
      // モデル自身が ALLOW・軽微とした指摘は利用者に修正を求めない（自動承認はしない）
      decision = "ALLOW";
      autoApprovable = false;
    } else {
      for (const c of categories) decision = maxDecision(decision, CATEGORY_POLICY[c]);
    }
    for (const c of categories) {
      const floor = CATEGORY_SEVERITY_FLOOR[c];
      if (floor && decision !== "ALLOW") severity = maxSeverity(severity, floor);
    }
    if (out.human_review_required) autoApprovable = false;
    if (decision === "REQUEST_REVISION" && out.suggested_revision && checkRevision(input.text, out.suggested_revision).ok) {
      suggestedRevision = out.suggested_revision;
    }
  } else {
    source = llm?.status === "unavailable" ? "UNAVAILABLE" : "DISABLED";
    decision = "HUMAN_REVIEW";
    autoApprovable = false;
    messages.push(
      source === "UNAVAILABLE"
        ? "自動確認を実施できませんでした（混雑または停止中）。自由記述は管理者の確認後に公開されます。"
        : "自由記述は管理者の確認後に公開されます。",
    );
  }

  // 3. 決定論的検知（非ブロック）
  for (const f of input.rules) {
    if (f.code === "INVISIBLE_CHARACTERS") continue;
    autoApprovable = false;
    if (f.category === "PROMPT_INJECTION") {
      categories.add("PROMPT_INJECTION");
      decision = maxDecision(decision, "HUMAN_REVIEW");
      messages.push(f.message);
    } else if (RULE_ESCALATION.has(f.category)) {
      // 試験問題・教材・不正の語は従来から管理者審査（HOLD_COMMENT）。LLM が見落としても人の確認に回す。
      // 語の一致だけで修正を求めると正当な言及（「過去問は配られない」）まで直させるため、修正要求にはしない
      categories.add(f.category);
      decision = maxDecision(decision, "HUMAN_REVIEW");
    }
  }
  // 修正案は修正を求める場合のみ（規則で人の確認に引き上げたら出さない）
  if (decision !== "REQUEST_REVISION") suggestedRevision = null;

  if (decision !== "ALLOW") autoApprovable = false;
  if (decision === "ALLOW" && severity !== "NONE" && autoApprovable) severity = "NONE";
  return {
    decision,
    source,
    categories: [...categories],
    severity,
    violations: decision === "ALLOW" ? [] : violations,
    suggestedRevision,
    // LLM の BLOCK・修正要求は誤判定がありうるため、利用者は管理者審査を求められる（自由記述は審査まで非公開）
    canRequestHumanReview: decision === "REQUEST_REVISION" || decision === "BLOCK",
    autoApprovable,
    messages: [USER_MESSAGES[decision], ...messages.filter((m) => m !== USER_MESSAGES[decision])],
    versions,
  };
}
