import { apiHandler } from "@/server/http/handler";
import { rightsRequestSchema, submitRightsRequest } from "@/server/services/rights-service";

/** 大学メールを持たない権利者向けの削除依頼窓口（認証不要・Origin 検証・IP 単位の短期レート制限） */
export const POST = apiHandler({ route: "/api/rights-requests", auth: "none", body: rightsRequestSchema, maxBodyBytes: 8192 }, async (ctx) =>
  submitRightsRequest(ctx.body, ctx.clientIp),
);
