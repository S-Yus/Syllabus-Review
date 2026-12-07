import { z } from "zod";
import { adminLoginRateLimit } from "@/server/http/admin-guard";
import { apiHandler } from "@/server/http/handler";
import { adminCookieHeader, finishRegistration } from "@/server/services/admin-auth-service";

const body = z.object({ challengeId: z.string().max(64), response: z.record(z.string(), z.unknown()) }).strict();

export const POST = apiHandler({ route: "/api/admin/auth/register/verify", auth: "none", body, maxBodyBytes: 8192 }, async (ctx) => {
  await adminLoginRateLimit(ctx.clientIp);
  const { token, data } = await finishRegistration(ctx.body.challengeId, ctx.body.response);
  ctx.setCookies.push(adminCookieHeader(token));
  return { authenticated: true, csrfToken: data.csrf };
});
