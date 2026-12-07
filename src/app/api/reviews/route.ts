import { createReviewSchema } from "@/features/reviews/schema";
import { apiHandler } from "@/server/http/handler";
import { createReview } from "@/server/services/review-service";

export const POST = apiHandler({ route: "/api/reviews", auth: "student", body: createReviewSchema , quietLog: true }, async (ctx) =>
  createReview(ctx.session!, ctx.body),
);
