import { apiHandler } from "@/server/http/handler";
import { clearAdminCookieHeader, destroyAdminSession } from "@/server/services/admin-auth-service";

export const POST = apiHandler({ route: "/api/admin/auth/logout", auth: "admin" }, async (ctx) => {
  await destroyAdminSession(ctx.adminToken);
  ctx.setCookies.push(clearAdminCookieHeader());
  return { loggedOut: true };
});
