import { describe, expect, it } from "vitest";
import * as moderationRoute from "@/app/api/admin/moderation/route";
import * as moderationActRoute from "@/app/api/admin/moderation/[id]/route";
import * as adminOfferingRoute from "@/app/api/admin/offerings/[id]/route";
import * as adminSessionRoute from "@/app/api/admin/session/route";
import * as systemRoute from "@/app/api/admin/system/route";
import * as reportRoute from "@/app/api/reviews/[id]/report/route";
import * as rightsRoute from "@/app/api/rights-requests/route";
import * as reviewsRoute from "@/app/api/reviews/route";
import { getDb } from "@/server/db/client";
import { isSubmissionsPaused } from "@/server/repositories/settings-repository";
import { adminClient, createOffering, insertPublishedReviews, login, submitReview } from "../helpers/flows";
import { TestClient } from "../helpers/http";

describe("通報", () => {
  it("公開レビューを通報でき、同じセッションからの重複通報は 409", async () => {
    const { offering } = await createOffering();
    await insertPublishedReviews(offering.id, 1, () => ({ comment: "承認済みの記述" }));
    const review = await getDb().review.findFirstOrThrow();
    const c = await login();
    const r1 = await c.call(reportRoute.POST, { params: { id: review.id }, body: { reason: "INACCURATE", description: "内容が古い可能性" } });
    expect(r1.status).toBe(200);
    const r2 = await c.call(reportRoute.POST, { params: { id: review.id }, body: { reason: "OTHER" } });
    expect(r2.status).toBe(409);
    // 通報者の識別情報は保存しない
    const rep = await getDb().report.findFirstOrThrow();
    for (const k of Object.keys(rep)) expect(k).not.toMatch(/session|email|^ip|ipAddress|user|nullifier/i);
  });

  it("個人情報の通報で承認済み自由記述を即時に審査待ちへ戻す", async () => {
    const { offering } = await createOffering();
    await insertPublishedReviews(offering.id, 1, () => ({ comment: "承認済みの記述" }));
    const review = await getDb().review.findFirstOrThrow();
    const c = await login();
    await c.call(reportRoute.POST, { params: { id: review.id }, body: { reason: "PERSONAL_INFORMATION" } });
    expect((await getDb().review.findUniqueOrThrow({ where: { id: review.id } })).commentStatus).toBe("PENDING");
  });

  it("権利者の削除依頼は認証不要で受け付け、外部 URL は保存しない", async () => {
    const r = await new TestClient().call(rightsRoute.POST, {
      body: {
        contactName: "架空 太郎",
        contactEmail: "rights@example.org",
        relationship: "担当教員",
        targetUrl: "https://evil.example.com/x",
        description: "掲載内容について削除を依頼します。",
        consent: true,
      },
    });
    expect(r.status).toBe(200);
    const row = await getDb().rightsRequest.findFirstOrThrow();
    expect(row.targetUrl).toBeNull();
    expect(row.purgeAfter.getTime()).toBeGreaterThan(Date.now());
  });
});

describe("管理者", () => {
  it("管理 API は学生セッションでは使えない", async () => {
    const c = await login();
    expect((await c.call(adminSessionRoute.GET)).status).toBe(401);
    expect((await c.call(moderationRoute.GET, { path: "/api/admin/moderation" })).status).toBe(401);
  });

  it("審査キューに学生の個人情報・セッション・投稿者単位の情報を含めない", async () => {
    const c = await login();
    const { offering } = await createOffering();
    await submitReview(c, offering.id, { comment: "審査対象の自由記述です。" });
    const { client } = await adminClient();
    for (const kind of ["dashboard", "reviews", "comments", "reports", "actions"]) {
      const r = await client.call(moderationRoute.GET, { path: `/api/admin/moderation?kind=${kind}` });
      expect(r.status).toBe(200);
      const text = JSON.stringify(r.json);
      expect(text).not.toMatch(/shibaura-it\.ac\.jp|nullifier|anonSecret|receiptHash|sessionId|"sid"|ipAddress|userAgent/i);
      expect(text).not.toMatch(/198\.51\.100\./);
    }
  });

  it("自由記述の承認・レビュー非公開を監査ログに記録する", async () => {
    const c = await login();
    const { offering } = await createOffering();
    const r = await submitReview(c, offering.id, { comment: "承認待ちの自由記述です。" });
    const { client } = await adminClient();
    const a = await client.call(moderationActRoute.POST, { params: { id: r.json.reviewId }, body: { action: "APPROVE_COMMENT", reasonCode: "POLICY_COMPLIANT" } });
    expect(a.status).toBe(200);
    const h = await client.call(moderationActRoute.POST, { params: { id: r.json.reviewId }, body: { action: "HIDE_REVIEW", reasonCode: "HARASSMENT" } });
    expect(h.status).toBe(200);
    const review = await getDb().review.findUniqueOrThrow({ where: { id: r.json.reviewId } });
    expect(review.commentStatus).toBe("APPROVED");
    expect(review.status).toBe("HIDDEN");
    expect(await getDb().moderationAction.count()).toBe(2);
  });

  it("管理 API も CSRF トークン必須", async () => {
    const { client } = await adminClient();
    const r = await client.call(systemRoute.POST, { body: { action: "pause", reasonCode: "OTHER" }, csrf: null });
    expect(r.status).toBe(403);
  });

  it("投稿受付を緊急停止すると新規投稿は 503 相当で拒否", async () => {
    const { client } = await adminClient();
    expect((await client.call(systemRoute.POST, { body: { action: "pause", reasonCode: "OTHER" } })).status).toBe(200);
    expect(await isSubmissionsPaused()).toBe(true);
    const c = await login();
    const { offering } = await createOffering();
    const r = await c.call(reviewsRoute.POST, { body: {} });
    expect(r.status).not.toBe(200);
    const s = await submitReview(c, offering.id).catch(() => null);
    expect(s?.status === 200).toBe(false);
  });

  it("シラバス URL は公式ドメインの https のみ", async () => {
    const { client } = await adminClient();
    const { offering } = await createOffering();
    const bad = await client.call(adminOfferingRoute.PATCH, { method: "PATCH", params: { id: offering.id }, body: { syllabusUrl: "https://evil.example.com/", reasonCode: "OTHER" } });
    expect(bad.status).toBe(422);
    const ok = await client.call(adminOfferingRoute.PATCH, {
      method: "PATCH",
      params: { id: offering.id },
      body: { syllabusUrl: "https://syllabus.sic.shibaura-it.ac.jp/x", changeFlags: ["INSTRUCTOR_CHANGED"], reasonCode: "OTHER" },
    });
    expect(ok.status).toBe(200);
    const o = await getDb().courseOffering.findUniqueOrThrow({ where: { id: offering.id }, include: { metadata: true } });
    expect(o.metadataVersion).toBe(2);
    expect(o.metadata?.changeFlags).toEqual(["INSTRUCTOR_CHANGED"]);
  });

  it("無効化された管理者のセッションは直ちに使えなくなる", async () => {
    const { client, admin } = await adminClient();
    await getDb().adminUser.update({ where: { id: admin.id }, data: { disabled: true } });
    expect((await client.call(adminSessionRoute.GET)).status).toBe(401);
  });
});
