import { apiHandler } from "@/server/http/handler";
import { requireUuid } from "@/server/http/params";
import { getOffering } from "@/server/services/course-service";

export const GET = apiHandler({ route: "/api/offerings/:id", auth: "student" }, async (ctx) =>
  getOffering(requireUuid(ctx.params.id, "開講クラス")),
);
