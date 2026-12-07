import { apiHandler } from "@/server/http/handler";
import { requireUuid } from "@/server/http/params";
import { reportActionSchema, resolveReport } from "@/server/services/moderation-service";

export const POST = apiHandler({ route: "/api/admin/reports/:id", auth: "admin", body: reportActionSchema, maxBodyBytes: 2048 }, async (ctx) =>
  resolveReport(ctx.admin!.adminId, requireUuid(ctx.params.id, "通報"), ctx.body),
);
