import { getEnv } from "@/lib/config/env";
import { apiHandler, parseCookies } from "@/server/http/handler";
import { SESSION_COOKIE, canUseStudentFeatures, loadSession, sessionCookieHeader } from "@/server/services/session-service";

export const GET = apiHandler({ route: "/api/session", auth: "none" }, async (ctx) => {
  const env = getEnv();
  const token = parseCookies(ctx.req.headers.get("cookie"))[SESSION_COOKIE];
  const loaded = await loadSession(token);
  if (!loaded) {
    return { authenticated: false, verificationMode: env.studentVerificationMode, studentFeaturesEnabled: env.studentFeaturesEnabled };
  }
  if (loaded.rotatedToken) ctx.setCookies.push(sessionCookieHeader(loaded.rotatedToken, env.NODE_ENV === "production"));
  return {
    authenticated: true,
    studentFeatures: canUseStudentFeatures(loaded.data),
    verificationMode: env.studentVerificationMode,
    gpaBand: loaded.data.gpaBand,
    csrfToken: loaded.data.csrf,
    expiresAt: new Date(loaded.data.expiresAt).toISOString(),
  };
});
