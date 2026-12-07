import { z } from "zod";
import { GpaBand } from "@/generated/prisma/enums";
import { Errors } from "@/lib/errors";
import { apiHandler } from "@/server/http/handler";
import { updateSessionData } from "@/server/services/session-service";

const body = z.object({ gpaBand: z.enum(GpaBand).nullable() }).strict();

/** セッション内の GPA 帯設定のみを変更する（過去レビューの GPA 帯は書き換えない） */
export const PATCH = apiHandler({ route: "/api/session/preferences", auth: "session", body, maxBodyBytes: 512 }, async (ctx) => {
  const updated = await updateSessionData(ctx.sessionToken!, (d) => {
    d.gpaBand = ctx.body.gpaBand;
  });
  if (!updated) throw Errors.unauthorized();
  return { gpaBand: updated.gpaBand };
});
