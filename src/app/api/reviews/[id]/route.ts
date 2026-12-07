import { manageReviewSchema, updateReviewSchema } from "@/features/reviews/schema";
import { apiHandler } from "@/server/http/handler";
import { requireUuid } from "@/server/http/params";
import { deleteReview, updateReview } from "@/server/services/review-service";

/** 編集：有効な匿名セッション + 対象レビューの管理用シークレット（本文で送信。URL に含めない） */
export const PATCH = apiHandler({ route: "/api/reviews/:id", auth: "student", body: updateReviewSchema , quietLog: true }, async (ctx) =>
  updateReview(ctx.session!, requireUuid(ctx.params.id, "レビュー"), ctx.body),
);

export const DELETE = apiHandler({ route: "/api/reviews/:id", auth: "student", body: manageReviewSchema, maxBodyBytes: 1024 , quietLog: true }, async (ctx) =>
  deleteReview(ctx.session!, requireUuid(ctx.params.id, "レビュー"), ctx.body.managementSecret),
);
