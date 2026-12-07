import { apiHandler } from "@/server/http/handler";
import { requireUuid } from "@/server/http/params";
import { reportOffering, reportSchema } from "@/server/services/report-service";

export const POST = apiHandler({ route: "/api/offerings/:id/report", auth: "student", body: reportSchema, maxBodyBytes: 8192 }, async (ctx) =>
  reportOffering(ctx.session!, requireUuid(ctx.params.id, "開講クラス"), ctx.body),
);
