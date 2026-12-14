import { z } from "zod";
import { apiHandler } from "@/server/http/handler";
import { intParam } from "@/server/http/params";
import { llmModerationOverview } from "@/server/moderation/admin";
import { dashboard, listModerationActions, listQueue, listReports, listRightsRequests } from "@/server/services/moderation-service";

const kind = z.enum(["dashboard", "reviews", "comments", "reports", "actions", "rights", "llm"]);

/** 管理者用審査一覧（学生の個人情報・セッション・投稿者単位の関連付けは一切返さない） */
export const GET = apiHandler({ route: "/api/admin/moderation", auth: "admin" }, async (ctx) => {
  const url = new URL(ctx.req.url);
  const k = kind.catch("dashboard").parse(url.searchParams.get("kind") ?? "dashboard");
  const page = intParam(url.searchParams.get("page"), 1, 1, 10000);
  switch (k) {
    case "reviews":
    case "comments":
      return listQueue(k, page);
    case "reports":
      return listReports(page);
    case "actions":
      return { items: await listModerationActions(page) };
    case "llm":
      return llmModerationOverview();
    case "rights":
      return { items: await listRightsRequests() };
    default:
      return dashboard();
  }
});
