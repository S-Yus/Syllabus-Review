import { manageReviewSchema } from "@/features/reviews/schema";
import { apiHandler } from "@/server/http/handler";
import { requireUuid } from "@/server/http/params";
import { getOwnReviewStatus } from "@/server/services/review-service";

export const POST = apiHandler(
  { route: "/api/reviews/:id/manage-status", auth: "student", body: manageReviewSchema, maxBodyBytes: 1024 , quietLog: true },
  async (ctx) => getOwnReviewStatus(requireUuid(ctx.params.id, "レビュー"), ctx.body.managementSecret, ctx.session!),
);
