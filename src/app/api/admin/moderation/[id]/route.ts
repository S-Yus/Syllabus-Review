import { apiHandler } from "@/server/http/handler";
import { requireUuid } from "@/server/http/params";
import { actOnReview, reviewActionSchema } from "@/server/services/moderation-service";

export const POST = apiHandler({ route: "/api/admin/moderation/:id", auth: "admin", body: reviewActionSchema, maxBodyBytes: 2048 }, async (ctx) =>
  actOnReview(ctx.admin!.adminId, requireUuid(ctx.params.id, "レビュー"), ctx.body),
);
