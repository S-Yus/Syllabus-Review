import { z } from "zod";
import { apiHandler } from "@/server/http/handler";
import { requireUuid } from "@/server/http/params";
import { closeRightsRequest, REASON_CODES } from "@/server/services/moderation-service";

const body = z.object({ reasonCode: z.enum(REASON_CODES) }).strict();

export const POST = apiHandler({ route: "/api/admin/rights/:id", auth: "admin", body, maxBodyBytes: 512 }, async (ctx) =>
  closeRightsRequest(ctx.admin!.adminId, requireUuid(ctx.params.id, "依頼"), ctx.body.reasonCode),
);
