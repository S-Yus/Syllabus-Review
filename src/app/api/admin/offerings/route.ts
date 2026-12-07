import { apiHandler } from "@/server/http/handler";
import { intParam } from "@/server/http/params";
import { listOfferingsForAdmin } from "@/server/services/moderation-service";

export const GET = apiHandler({ route: "/api/admin/offerings", auth: "admin" }, async (ctx) => {
  const url = new URL(ctx.req.url);
  return listOfferingsForAdmin(url.searchParams.get("q") ?? "", intParam(url.searchParams.get("page"), 1, 1, 10000));
});
