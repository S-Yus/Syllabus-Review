import { apiHandler } from "@/server/http/handler";
import { clearSessionCookieHeader, destroySession } from "@/server/services/session-service";

export const POST = apiHandler({ route: "/api/auth/logout", auth: "session" }, async (ctx) => {
  await destroySession(ctx.sessionToken);
  ctx.setCookies.length = 0;
  ctx.setCookies.push(clearSessionCookieHeader());
  return { loggedOut: true };
});
