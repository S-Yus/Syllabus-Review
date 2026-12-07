import { z } from "zod";
import { adminLoginRateLimit } from "@/server/http/admin-guard";
import { apiHandler } from "@/server/http/handler";
import { beginRegistration } from "@/server/services/admin-auth-service";

const body = z.object({ enrollmentToken: z.string().max(64) }).strict();

/** 公開登録機能はない。CLI で発行された 1 時間有効の登録トークンが必要 */
export const POST = apiHandler({ route: "/api/admin/auth/register/options", auth: "none", body, maxBodyBytes: 1024 }, async (ctx) => {
  await adminLoginRateLimit(ctx.clientIp);
  return beginRegistration(ctx.body.enrollmentToken);
});
