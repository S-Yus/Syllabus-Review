import { apiHandler } from "@/server/http/handler";

export const GET = apiHandler({ route: "/api/admin/session", auth: "admin" }, async (ctx) => ({
  username: ctx.admin!.username,
  displayName: ctx.admin!.displayName,
  csrfToken: ctx.admin!.csrf,
}));
