import { moderateCommentSchema } from "@/features/reviews/schema";
import { apiHandler } from "@/server/http/handler";
import { precheckComment } from "@/server/moderation/gate";

// 投稿前の自由記述確認。本文はログ・DB に残さない（quietLog: 時刻の記録も残さない）
export const POST = apiHandler(
  { route: "/api/reviews/moderate-comment", auth: "student", body: moderateCommentSchema, maxBodyBytes: 8 * 1024, quietLog: true },
  async (ctx) => precheckComment(ctx.session!, ctx.body.comment as string),
);
