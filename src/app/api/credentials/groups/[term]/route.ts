import { apiHandler } from "@/server/http/handler";
import { getGroupSnapshot } from "@/server/services/credential-service";

/** 学期のグループの全構成員（端末で Merkle 経路を計算する。自分の commitment をサーバーに示さないため全件を返す） */
export const GET = apiHandler({ route: "/api/credentials/groups/:term", auth: "student", quietLog: true }, async (ctx) =>
  getGroupSnapshot(ctx.session!, String(ctx.params.term ?? "")),
);
