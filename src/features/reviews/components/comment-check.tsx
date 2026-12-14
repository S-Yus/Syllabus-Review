"use client";

import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";

/** /api/reviews/moderate-comment の応答（src/server/moderation/gate.ts の PrecheckResponse と同じ形） */
export interface CommentCheckResult {
  decision: "ALLOW" | "REQUEST_REVISION" | "HUMAN_REVIEW" | "BLOCK";
  categories: { code: string; label: string }[];
  violations: { category: string; label: string; quote: string; reason: string }[];
  suggestedRevision: string | null;
  canRequestHumanReview: boolean;
  mustRevise: boolean;
  messages: string[];
  checkedBy: "LLM" | "RULES" | "UNAVAILABLE" | "DISABLED";
}

/**
 * 自由記述の自動確認の結果表示。
 * - 引用・理由・修正案はテキストとしてのみ表示する（HTML として解釈しない。React の既定のエスケープ）。
 * - 修正案は利用者が「修正案を使う」を押したときだけ本文に反映し、反映後は再確認が必要。
 * - 自動判定は参考であり、同意できない場合は管理者の確認を依頼できる（個人情報・連絡先の機械検出は除く）。
 */
export function CommentCheckPanel({
  result,
  humanReviewRequested,
  onApplySuggestion,
  onEditSelf,
  onRequestHumanReview,
}: {
  result: CommentCheckResult;
  humanReviewRequested: boolean;
  onApplySuggestion: (text: string) => void;
  onEditSelf: () => void;
  onRequestHumanReview: () => void;
}) {
  if (!result.mustRevise) {
    if (result.decision === "HUMAN_REVIEW") {
      return (
        <Alert variant="info" title="自由記述は管理者の確認後に公開されます">
          {result.messages[0]}
          {result.checkedBy === "UNAVAILABLE" || result.checkedBy === "DISABLED" ? " 構造化された回答（難易度・課題量など）はこれまでどおり投稿・集計されます。" : null}
        </Alert>
      );
    }
    return null;
  }
  const title = result.decision === "BLOCK" ? "このままでは自由記述を投稿できません" : "自由記述の表現の見直しをお願いします";
  return (
    <div role="region" aria-labelledby="comment-check-title" className="space-y-3 rounded-md border border-warn/50 bg-warn-soft p-3">
      <h3 id="comment-check-title" className="text-sm font-semibold">
        {title}
      </h3>
      <p className="text-sm">{result.messages[0]}</p>
      {result.violations.length > 0 && (
        <ul className="space-y-2 text-sm">
          {result.violations.map((x, i) => (
            <li key={i} className="rounded border border-border bg-surface p-2">
              <span className="mr-2 inline-block rounded bg-warn-soft border border-warn/40 px-1.5 text-xs">{x.label}</span>
              <q className="break-words font-medium">{x.quote}</q>
              <span className="mt-1 block text-xs text-ink-muted">{x.reason}</span>
            </li>
          ))}
        </ul>
      )}
      {result.messages.slice(1).map((m, i) => (
        <p key={i} className="text-xs text-ink-muted">
          {m}
        </p>
      ))}
      {result.suggestedRevision && (
        <div className="space-y-1">
          <p className="text-xs text-ink-muted">書き直しの例（自動生成。内容が正しいか確認してから使ってください）</p>
          <blockquote className="whitespace-pre-wrap break-words rounded border-l-4 border-accent bg-surface p-2 text-sm">{result.suggestedRevision}</blockquote>
        </div>
      )}
      <div className="flex flex-wrap gap-2">
        {result.suggestedRevision && (
          <Button type="button" variant="outline" onClick={() => onApplySuggestion(result.suggestedRevision!)}>
            修正案を使う
          </Button>
        )}
        <Button type="button" variant="outline" onClick={onEditSelf}>
          自分で書き直す
        </Button>
        {result.canRequestHumanReview && (
          <Button type="button" variant="outline" onClick={onRequestHumanReview} aria-pressed={humanReviewRequested}>
            {humanReviewRequested ? "管理者の確認を依頼済み" : "このまま管理者に確認を依頼する"}
          </Button>
        )}
      </div>
      <p className="text-xs text-ink-muted">
        自動確認はローカルで動作する AI と機械的な検出によるもので、誤ることがあります。講義への批判や低い評価そのものは問題ありません。
        {result.canRequestHumanReview ? "判定に同意できない場合は管理者に確認を依頼できます（確認されるまで自由記述は公開されません）。" : ""}
      </p>
    </div>
  );
}
