import { apiHandler } from "@/server/http/handler";
import { requireUuid } from "@/server/http/params";
import { llmFeedbackSchema, recordLlmFeedback } from "@/server/moderation/admin";

/** 自動確認の判定に対する管理者の訂正（誤判定統計用。学習データとしては使わない） */
export const POST = apiHandler(
  { route: "/api/admin/moderation/:id/llm-feedback", auth: "admin", body: llmFeedbackSchema, maxBodyBytes: 1024 },
  async (ctx) => recordLlmFeedback(ctx.admin!.adminId, requireUuid(ctx.params.id, "レビュー"), ctx.body),
);
