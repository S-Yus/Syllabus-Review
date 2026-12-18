import { z } from "zod";
import { apiHandler } from "@/server/http/handler";
import { registerCommitment } from "@/server/services/credential-service";

const body = z.object({ term: z.string().max(8), commitment: z.string().max(80) }).strict();

/** 匿名の投稿権の登録（学期ごと。発行記録で回数を数える。D-26） */
export const POST = apiHandler({ route: "/api/credentials/register", auth: "student", body, maxBodyBytes: 512, quietLog: true }, async (ctx) =>
  registerCommitment(ctx.session!, ctx.body.term, ctx.body.commitment),
);
