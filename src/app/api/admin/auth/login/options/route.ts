import { adminLoginRateLimit } from "@/server/http/admin-guard";
import { apiHandler } from "@/server/http/handler";
import { beginLogin } from "@/server/services/admin-auth-service";

export const POST = apiHandler({ route: "/api/admin/auth/login/options", auth: "none", maxBodyBytes: 256 }, async (ctx) => {
  await adminLoginRateLimit(ctx.clientIp);
  return beginLogin();
});
