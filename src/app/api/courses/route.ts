import rateLimits from "@config/rate-limits.json";
import { Errors } from "@/lib/errors";
import { apiHandler } from "@/server/http/handler";
import { consumeRateLimits } from "@/server/redis/rate-limit";
import { parseSearchParams, search } from "@/server/services/course-service";

export const GET = apiHandler({ route: "/api/courses", auth: "student" }, async (ctx) => {
  const limit = await consumeRateLimits([{ scope: "search", subject: ctx.session!.sid, rules: rateLimits.search.perSession }]);
  if (!limit.allowed) throw Errors.rateLimited(limit.retryAfterSeconds);
  return search(parseSearchParams(new URL(ctx.req.url).searchParams));
});
