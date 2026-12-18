/**
 * 独立監査：匿名性の攻撃経路の再現テスト（docs/PRIVACY_AUDIT.md）。
 * 各テストは「安全であるべき挙動」を表明する。修正前に失敗したテストは、その Finding が実在した証拠。
 */
import { describe, expect, it, vi } from "vitest";
import * as reviewsListRoute from "@/app/api/offerings/[id]/reviews/route";
import * as sessionRoute from "@/app/api/session/route";
import { getDb } from "@/server/db/client";
import { getRedis } from "@/server/redis/client";
import { termOfOffering } from "@/server/services/credential-service";
import { runStatisticsSnapshot } from "@/server/services/statistics-service";
import { createOffering, deviceIdentity, insertPublishedReviews, login, submitReview } from "../helpers/flows";
import { TestClient } from "../helpers/http";

/** 運営者権限（Redis・PostgreSQL・環境変数の秘密鍵）を持つ攻撃者が見られる保存データを文字列として集める */
async function serverStateDump(): Promise<string> {
  const redis = getRedis();
  const parts: string[] = [];
  for (const k of await redis.keys("*")) {
    const type = await redis.type(k);
    if (type === "string") parts.push(k, String(await redis.get(k)));
    else if (type === "hash") parts.push(k, JSON.stringify(await redis.hgetall(k)));
    else parts.push(k);
  }
  const db = getDb();
  parts.push(
    JSON.stringify(await db.reviewSubmissionKey.findMany()),
    JSON.stringify(await db.credentialMember.findMany()),
    JSON.stringify(await db.credentialRoot.findMany()),
    JSON.stringify(await db.issuanceRecord.findMany()),
    JSON.stringify(await db.review.findMany()),
  );
  return parts.join("\n");
}

describe("ANON-01 保存データから講義横断の投稿を結び付けられない", () => {
  it("修正後（D-26）：nullifier は端末の秘密からしか計算できず、その秘密は Redis・DB のどこにも無い", async () => {
    const a = await createOffering();
    const b = await createOffering();
    const c = await login(new TestClient("198.51.100.21"));
    expect((await submitReview(c, a.offering.id)).status).toBe(200);
    expect((await submitReview(c, b.offering.id)).status).toBe(200);
    const term = termOfOffering(a.offering);
    const id = deviceIdentity(c, term)!;
    const dump = await serverStateDump();
    // 端末の秘密（秘密鍵・秘密スカラー）はサーバーに送られない
    expect(dump).not.toContain(id.export());
    expect(dump).not.toContain(id.secretScalar.toString());
    // 2 講義の nullifier は別の値で、commitment とも一致しない（保存データ上で同一人物と分からない）
    const keys = await getDb().reviewSubmissionKey.findMany({ where: { offeringId: { in: [a.offering.id, b.offering.id] } } });
    expect(keys).toHaveLength(2);
    expect(keys[0]!.nullifierHash).not.toBe(keys[1]!.nullifierHash);
    expect(keys.map((k) => k.nullifierHash)).not.toContain(id.commitment.toString());
  });

  it("セッションのトークン更新（24 時間）後も、同じ端末からの同じ講義への再投稿は拒否される", async () => {
    const a = await createOffering();
    const c = await login(new TestClient("198.51.100.22"));
    expect((await submitReview(c, a.offering.id)).status).toBe(200);
    const spy = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 25 * 3600_000);
    try {
      // トークン更新後はブラウザと同様に /api/session から新しい CSRF トークンを取得する
      const s = await c.call<{ csrfToken: string }>(sessionRoute.GET);
      c.csrf = s.json.csrfToken;
      const second = await submitReview(c, a.offering.id);
      expect(second.status).toBe(409);
    } finally {
      spy.mockRestore();
    }
  });
});

describe("ANON-02 投稿の正確な時刻をアプリのログに残さない", () => {
  it("レビュー投稿の成功時に info ログを出力しない（Docker のログ時刻で投稿時刻が分かるため）", async () => {
    const a = await createOffering();
    const c = await login(new TestClient("198.51.100.23"));
    const lines: string[] = [];
    const prev = process.env.LOG_IN_TESTS;
    process.env.LOG_IN_TESTS = "1";
    const spy = vi.spyOn(console, "log").mockImplementation((l: string) => void lines.push(String(l)));
    try {
      expect((await submitReview(c, a.offering.id)).status).toBe(200);
    } finally {
      spy.mockRestore();
      process.env.LOG_IN_TESTS = prev;
    }
    const reviewLines = lines.filter((l) => /review\.|"route":"\/api\/reviews"/.test(l));
    expect(reviewLines).toEqual([]);
  });
});

describe("ANON-03 個別レビューは週次スナップショットまで公開一覧に出さない", () => {
  it("新規投稿は次回スナップショットまで一覧に現れない（投稿時刻の観測・差分を防ぐ）", async () => {
    const a = await createOffering();
    await insertPublishedReviews(a.offering.id, 12);
    await runStatisticsSnapshot();
    const c = await login(new TestClient("198.51.100.24"));
    type L = { available: boolean; items: { id: string }[] };
    const before = await c.call<L>(reviewsListRoute.GET, { params: { id: a.offering.id }, path: "/x?pageSize=50" });
    const posted = await submitReview(c, a.offering.id);
    expect(posted.status).toBe(200);
    expect(posted.json.status).toBe("PUBLISHED");
    const after = await c.call<L>(reviewsListRoute.GET, { params: { id: a.offering.id }, path: "/x?pageSize=50" });
    expect(after.json.items.map((i) => i.id)).not.toContain(posted.json.reviewId);
    expect(after.json.items.length).toBe(before.json.items.length);
  });
});

describe("ANON-04 PostgreSQL の物理層（記録のみ）", () => {
  it("レビュー行と nullifier 行の xmin を比較した結果を記録する（修正後は nullifier が匿名シークレットなしでは無意味になることで緩和）", async () => {
    const a = await createOffering();
    const c = await login(new TestClient("198.51.100.25"));
    const r = await submitReview(c, a.offering.id);
    const rows = await getDb().$queryRawUnsafe<{ same: boolean }[]>(
      `SELECT (SELECT xmin::text FROM reviews WHERE id = $1::uuid) = (SELECT xmin::text FROM review_submission_keys LIMIT 1) AS same`,
      r.json.reviewId,
    );
    // 同一トランザクションで挿入するため一致する（＝ nullifier とレビューは DB 管理者には結合可能）。
    // これは記録用の表明であり、ANON-01 の修正（匿名シークレットを Redis に置かない）で実害を無くす。
    expect(rows[0]!.same).toBe(true);
  });
});
