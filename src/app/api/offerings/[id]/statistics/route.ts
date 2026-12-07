import { apiHandler } from "@/server/http/handler";
import { requireUuid } from "@/server/http/params";
import { getOfferingStatistics } from "@/server/services/course-service";

/** 公開集計（PUBLIC 層のスナップショットのみ。抑制前の統計にはアクセスできない） */
export const GET = apiHandler({ route: "/api/offerings/:id/statistics", auth: "student" }, async (ctx) =>
  getOfferingStatistics(requireUuid(ctx.params.id, "開講クラス")),
);
