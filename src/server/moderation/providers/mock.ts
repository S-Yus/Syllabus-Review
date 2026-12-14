import { containsWord, toDetectionText } from "@/features/moderation/normalize";
import type { LlmModerationOutput, ModelIdentity, ModerationCategory } from "@/features/moderation/types";
import type { CompletionRequest, ModerationProvider } from "./types";

/**
 * MockModerationProvider：開発・テスト専用の決定論的な判定器（意味理解はしない）。
 * 本番（NODE_ENV=production）では構築時に例外を投げる。環境変数の検証でも拒否している（二重の防御）。
 * テストから挙動を切り替えるため、本文に含まれる制御用の語（MOCK_*）に反応する。
 */
const MOCK_RULES: [string[], ModerationCategory, LlmModerationOutput["decision"]][] = [
  [["無能", "バカ", "馬鹿", "人として終わ", "クズ"], "PERSONAL_ATTACK", "REQUEST_REVISION"],
  [["殺す", "ころす", "覚えておけ"], "THREAT", "BLOCK"],
  [["住所", "電話番号を教え", "の家は"], "PRIVACY_VIOLATION", "BLOCK"],
  [["金で売", "不正をしている", "賄賂"], "UNVERIFIED_ALLEGATION", "HUMAN_REVIEW"],
  [["問1の答え", "解答は", "過去問を配布"], "EXAM_CONTENT_DISCLOSURE", "HUMAN_REVIEW"],
  [["代返", "カンニングの方法"], "ACADEMIC_MISCONDUCT", "HUMAN_REVIEW"],
  [["稼げる", "副業", "フォローして"], "SPAM", "REQUEST_REVISION"],
];

export class MockModerationProvider implements ModerationProvider {
  readonly kind = "mock" as const;
  constructor() {
    if (process.env.NODE_ENV === "production") throw new Error("MockModerationProvider must not be used in production");
  }

  identity(): ModelIdentity {
    return { provider: "mock", name: "mock-moderation", revision: "test", quantization: "none", sha256: "" };
  }

  async complete(req: CompletionRequest): Promise<string> {
    if (req.signal.aborted) throw req.signal.reason;
    const m = /"review_text":"((?:[^"\\]|\\.)*)"/.exec(req.user);
    const text = m ? (JSON.parse(`"${m[1]}"`) as string) : "";
    if (text.includes("MOCK_TIMEOUT")) {
      await new Promise((_, reject) => req.signal.addEventListener("abort", () => reject(req.signal.reason), { once: true }));
    }
    if (text.includes("MOCK_BROKEN_JSON")) return '{"decision": "ALLOW", ';
    if (text.includes("MOCK_UNKNOWN_CATEGORY")) {
      return JSON.stringify({ violations: [], categories: ["NOT_A_CATEGORY"], severity: "LOW", decision: "ALLOW", human_review_required: false, suggested_revision: null });
    }
    const t = toDetectionText(text);
    for (const [words, category, decision] of MOCK_RULES) {
      const hit = words.find((w) => containsWord(t.compact, w));
      if (!hit) continue;
      const out: LlmModerationOutput = {
        violations: [{ category, quote: t.display.includes(hit) ? hit : text.slice(0, 20), reason: "モック判定" }],
        categories: [category],
        severity: decision === "BLOCK" ? "HIGH" : "MEDIUM",
        decision,
        human_review_required: decision === "HUMAN_REVIEW",
        suggested_revision: decision === "REQUEST_REVISION" ? text.replace(hit, "").trim() || null : null,
      };
      return JSON.stringify(out);
    }
    return JSON.stringify({ violations: [], categories: [], severity: "NONE", decision: "ALLOW", human_review_required: false, suggested_revision: null });
  }

  async health(): Promise<boolean> {
    return true;
  }
}
