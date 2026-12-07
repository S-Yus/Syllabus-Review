import { z } from "zod";
import { apiHandler } from "@/server/http/handler";
import { startFormSession } from "@/server/services/review-service";

const body = z.object({ offeringId: z.uuid(), renew: z.boolean().default(false) }).strict();

export const POST = apiHandler({ route: "/api/reviews/form-session", auth: "student", body, maxBodyBytes: 512 , quietLog: true }, async (ctx) =>
  startFormSession(ctx.session!, ctx.body.offeringId, ctx.body.renew),
);
