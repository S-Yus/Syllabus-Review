/**
 * 自由記述の意味的監査（Local LLM Semantic Moderation）の共通型。
 * 判定は「投稿内容がガイドラインに沿っているか」の参考情報であり、事実性・投稿者の誠実性の判定ではない。
 */

export const MODERATION_DECISIONS = ["ALLOW", "REQUEST_REVISION", "HUMAN_REVIEW", "BLOCK"] as const;
export type ModerationDecision = (typeof MODERATION_DECISIONS)[number];

export const MODERATION_CATEGORIES = [
  "PERSONAL_ATTACK",
  "HARASSMENT",
  "DISCRIMINATION",
  "THREAT",
  "PERSONAL_INFORMATION",
  "PRIVACY_VIOLATION",
  "UNVERIFIED_ALLEGATION",
  "COPYRIGHT_RISK",
  "EXAM_CONTENT_DISCLOSURE",
  "ACADEMIC_MISCONDUCT",
  "SPAM",
  "OFF_TOPIC",
  "PROMPT_INJECTION",
  "OTHER",
] as const;
export type ModerationCategory = (typeof MODERATION_CATEGORIES)[number];

export const MODERATION_SEVERITIES = ["NONE", "LOW", "MEDIUM", "HIGH", "CRITICAL"] as const;
export type ModerationSeverity = (typeof MODERATION_SEVERITIES)[number];

export const SEVERITY_RANK: Record<ModerationSeverity, number> = { NONE: 0, LOW: 1, MEDIUM: 2, HIGH: 3, CRITICAL: 4 };

export const DECISION_RANK: Record<ModerationDecision, number> = { ALLOW: 0, REQUEST_REVISION: 1, HUMAN_REVIEW: 2, BLOCK: 3 };

/** 判定の出どころ。LLM 以外は「意味的監査を実施していない」 */
export type ModerationSource =
  | "LLM" // ローカル LLM の判定を検証済み
  | "RULES" // 決定論的検知（個人情報など）で確定。LLM を呼んでいない
  | "UNAVAILABLE" // LLM が停止・タイムアウト・不正な出力・混雑
  | "DISABLED"; // 運営者が LLM 監査を無効化（停止スイッチ・未設定）

export interface Violation {
  category: ModerationCategory;
  /** 入力本文中の該当箇所（本文の部分文字列であることを検証済み） */
  quote: string;
  reason: string;
}

/** LLM 出力を検証した後の形（snake_case は LLM の出力形式に合わせる） */
export interface LlmModerationOutput {
  decision: ModerationDecision;
  categories: ModerationCategory[];
  severity: ModerationSeverity;
  violations: Violation[];
  suggested_revision: string | null;
  human_review_required: boolean;
}

/** 決定論的検知の結果 */
export interface DeterministicFinding {
  category: ModerationCategory;
  code: string;
  /** 利用者に示す理由（本文は含めない） */
  message: string;
  quote: string | null;
  /** true: LLM の判定にかかわらず投稿前に修正を求める */
  blocking: boolean;
}

/** ModerationPolicyEngine の最終判定（バックエンドが決める） */
export interface ModerationOutcome {
  decision: ModerationDecision;
  source: ModerationSource;
  categories: ModerationCategory[];
  severity: ModerationSeverity;
  violations: Violation[];
  /** 検証を通過した修正案のみ（利用者の確認なしには適用しない） */
  suggestedRevision: string | null;
  /** 利用者が「管理者審査を要求する」を選べるか（決定論的な個人情報検知では不可） */
  canRequestHumanReview: boolean;
  /** 自由記述を自動承認してよいか（requireApproval=false の運用時のみ意味を持つ） */
  autoApprovable: boolean;
  /** 利用者向けの説明 */
  messages: string[];
  versions: ModerationVersions;
}

export interface ModerationVersions {
  policyVersion: string;
  promptVersion: string;
  rulesVersion: string;
  model: ModelIdentity | null;
}

export interface ModelIdentity {
  provider: string;
  name: string;
  revision: string;
  quantization: string;
  sha256: string;
}

export const CATEGORY_LABELS: Record<ModerationCategory, string> = {
  PERSONAL_ATTACK: "人格攻撃",
  HARASSMENT: "誹謗中傷・嫌がらせ",
  DISCRIMINATION: "差別的表現",
  THREAT: "脅迫",
  PERSONAL_INFORMATION: "個人情報",
  PRIVACY_VIOLATION: "プライバシー侵害",
  UNVERIFIED_ALLEGATION: "根拠の示されていない重大な告発",
  COPYRIGHT_RISK: "著作権侵害の疑い",
  EXAM_CONTENT_DISCLOSURE: "試験問題・解答の転載",
  ACADEMIC_MISCONDUCT: "試験不正などを助長する情報",
  SPAM: "スパム",
  OFF_TOPIC: "講義と無関係な内容",
  PROMPT_INJECTION: "判定への指示・操作の試み",
  OTHER: "その他",
};

export const DECISION_LABELS: Record<ModerationDecision, string> = {
  ALLOW: "問題なし",
  REQUEST_REVISION: "修正のお願い",
  HUMAN_REVIEW: "管理者の確認が必要",
  BLOCK: "このままでは投稿できません",
};
