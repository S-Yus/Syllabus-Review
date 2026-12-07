import { z } from "zod";
import { getEnv } from "@/lib/config/env";
import { apiHandler } from "@/server/http/handler";
import { verifyOtp } from "@/server/services/auth-service";
import { canUseStudentFeatures, sessionCookieHeader } from "@/server/services/session-service";

const body = z.object({ challengeId: z.string().max(64), otp: z.string().max(16) }).strict();

export const POST = apiHandler({ route: "/api/auth/verify-otp", auth: "none", body, maxBodyBytes: 1024 }, async (ctx) => {
  const { token, data } = await verifyOtp({ challengeId: ctx.body.challengeId, otp: ctx.body.otp, clientIp: ctx.clientIp });
  // セッション固定攻撃対策：認証成功時に常に新しいトークンを発行する
  ctx.setCookies.push(sessionCookieHeader(token, getEnv().NODE_ENV === "production"));
  return { authenticated: true, studentFeatures: canUseStudentFeatures(data), csrfToken: data.csrf };
});
