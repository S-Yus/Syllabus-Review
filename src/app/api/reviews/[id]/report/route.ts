import { apiHandler } from "@/server/http/handler";
import { requireUuid } from "@/server/http/params";
import { reportReview, reportSchema } from "@/server/services/report-service";

export const POST = apiHandler({ route: "/api/reviews/:id/report", auth: "student", body: reportSchema, maxBodyBytes: 8192 , quietLog: true }, async (ctx) =>
  reportReview(ctx.session!, requireUuid(ctx.params.id, "レビュー"), ctx.body),
);
