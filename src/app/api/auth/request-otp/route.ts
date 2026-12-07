import { z } from "zod";
import { apiHandler } from "@/server/http/handler";
import { requestOtp } from "@/server/services/auth-service";

const body = z.object({ email: z.string().max(320), previousChallengeId: z.string().max(64).optional() }).strict();

export const POST = apiHandler({ route: "/api/auth/request-otp", auth: "none", body, maxBodyBytes: 1024 }, async (ctx) =>
  requestOtp({ email: ctx.body.email, previousChallengeId: ctx.body.previousChallengeId, clientIp: ctx.clientIp }),
);
