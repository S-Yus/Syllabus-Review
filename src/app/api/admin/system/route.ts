import { z } from "zod";
import { apiHandler } from "@/server/http/handler";
import { runRetention } from "@/server/jobs/retention";
import { setLlmKillSwitch } from "@/server/moderation/admin";
import { recordModerationAction } from "@/server/services/admin-auth-service";
import { REASON_CODES, setSubmissionsPaused, triggerRecompute } from "@/server/services/moderation-service";

const body = z.discriminatedUnion("action", [
  z.object({ action: z.literal("pause"), reasonCode: z.enum(REASON_CODES) }).strict(),
  z.object({ action: z.literal("resume"), reasonCode: z.enum(REASON_CODES) }).strict(),
  z.object({ action: z.literal("recompute_all") }).strict(),
  z.object({ action: z.literal("recompute_offering"), offeringId: z.uuid() }).strict(),
  z.object({ action: z.literal("run_retention") }).strict(),
  // LLM 自由記述確認の停止スイッチ（停止中は自由記述をすべて管理者確認に回す）
  z.object({ action: z.literal("llm_moderation_enable"), reasonCode: z.enum(REASON_CODES) }).strict(),
  z.object({ action: z.literal("llm_moderation_disable"), reasonCode: z.enum(REASON_CODES) }).strict(),
]);

export const POST = apiHandler({ route: "/api/admin/system", auth: "admin", body, maxBodyBytes: 1024 }, async (ctx) => {
  const adminId = ctx.admin!.adminId;
  switch (ctx.body.action) {
    case "pause":
      return setSubmissionsPaused(adminId, true, ctx.body.reasonCode);
    case "resume":
      return setSubmissionsPaused(adminId, false, ctx.body.reasonCode);
    case "recompute_all":
      return triggerRecompute(adminId, { all: true });
    case "recompute_offering":
      return triggerRecompute(adminId, { offeringId: ctx.body.offeringId });
    case "llm_moderation_enable":
      return setLlmKillSwitch(adminId, true, ctx.body.reasonCode);
    case "llm_moderation_disable":
      return setLlmKillSwitch(adminId, false, ctx.body.reasonCode);
    case "run_retention": {
      const r = await runRetention();
      await recordModerationAction({ adminId, targetType: "system", targetId: "retention", action: "RUN_RETENTION", reasonCode: "OTHER" });
      return r;
    }
  }
});
