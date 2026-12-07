import { apiHandler } from "@/server/http/handler";
import { requireUuid } from "@/server/http/params";
import { offeringUpdateSchema, updateOfferingMetadata } from "@/server/services/moderation-service";

export const PATCH = apiHandler({ route: "/api/admin/offerings/:id", auth: "admin", body: offeringUpdateSchema, maxBodyBytes: 4096 }, async (ctx) =>
  updateOfferingMetadata(ctx.admin!.adminId, requireUuid(ctx.params.id, "開講クラス"), ctx.body),
);
