import { apiHandler } from "@/server/http/handler";
import { intParam, requireUuid } from "@/server/http/params";
import { listPublicReviews } from "@/server/services/review-service";

export const GET = apiHandler({ route: "/api/offerings/:id/reviews", auth: "student" }, async (ctx) => {
  const url = new URL(ctx.req.url);
  return listPublicReviews(
    requireUuid(ctx.params.id, "開講クラス"),
    intParam(url.searchParams.get("page"), 1, 1, 10000),
    intParam(url.searchParams.get("pageSize"), 20, 1, 50),
  );
});
