import { describe, expect, it } from "vitest";
import * as manageRoute from "@/app/api/reviews/[id]/manage-status/route";
import * as reviewRoute from "@/app/api/reviews/[id]/route";
import * as listRoute from "@/app/api/offerings/[id]/reviews/route";
import * as statsRoute from "@/app/api/offerings/[id]/statistics/route";
import * as reviewsRoute from "@/app/api/reviews/route";
import { termCloseDate } from "@/features/credentials/terms";
import { getDb } from "@/server/db/client";
import { termOfOffering } from "@/server/services/credential-service";
import { runStatisticsSnapshot } from "@/server/services/statistics-service";
import { validFields } from "../helpers/fixtures";
import { createOffering, insertPublishedReviews, login, submitReview } from "../helpers/flows";
import { TestClient } from "../helpers/http";

describe("レビュー投稿", () => {
  it("投稿でき、管理用シークレットは一度だけ返され DB にはハッシュのみ保存される", async () => {
    const c = await login();
    const { offering } = await createOffering();
    const r = await submitReview(c, offering.id);
    expect(r.status).toBe(200);
    expect(r.json.managementSecret).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(r.json.status).toBe("PUBLISHED");

    const db = getDb();
    const receipt = await db.reviewReceipt.findFirstOrThrow({ where: { reviewId: r.json.reviewId } });
    expect(receipt.receiptHash).not.toContain(r.json.managementSecret);
    // 重複投稿防止キー（nullifier）はレビューと結び付かず、学期の受付終了の翌日に失効（D-26）
    const key = await db.reviewSubmissionKey.findFirstOrThrow({ where: { offeringId: offering.id } });
    expect(Object.keys(key)).not.toContain("reviewId");
    const term = termOfOffering(offering);
    expect(key.expiresDate.toISOString().slice(0, 10)).toBe(new Date(Date.parse(`${termCloseDate(term)}T00:00:00Z`) + 86400_000).toISOString().slice(0, 10));
    // 投稿日時は日付のみ
    const review = await db.review.findUniqueOrThrow({ where: { id: r.json.reviewId } });
    expect(review.createdDate.getUTCHours()).toBe(0);
    expect(review.createdDate.getUTCMinutes()).toBe(0);
  });

  it("同じ匿名セッションから同一講義に 2 回目は 409", async () => {
    const c = await login();
    const { offering } = await createOffering();
    expect((await submitReview(c, offering.id)).status).toBe(200);
    const second = await submitReview(c, offering.id);
    expect(second.status).toBe(409);
  });

  it("同時送信でも 1 件しか登録されない", async () => {
    const c = await login();
    const { offering } = await createOffering();
    const results = await Promise.all([submitReview(c, offering.id), submitReview(c, offering.id), submitReview(c, offering.id)]);
    expect(results.filter((r) => r.status === 200)).toHaveLength(1);
    expect(await getDb().review.count({ where: { offeringId: offering.id } })).toBe(1);
  });

  it("同じフォーム ID・ノンスでの再送は同一結果を返す（冪等）", async () => {
    const c = await login();
    const { offering } = await createOffering();
    const first = await submitReview(c, offering.id);
    const retry = await c.call<{ reviewId: string; managementSecret: string }>(reviewsRoute.POST, {
      body: {
        ...validFields(),
        offeringId: offering.id,
        formId: first.formId,
        clientNonce: first.nonce,
        confirmations: { attended: true, fromExperience: true, noPersonalInfo: true, noExamContent: true, agreeGuidelines: true },
      },
    });
    expect(retry.status).toBe(200);
    expect(retry.json.reviewId).toBe(first.json.reviewId);
    expect(retry.json.managementSecret).toBe(first.json.managementSecret);
    expect(await getDb().review.count()).toBe(1);
  });

  it("開講前の講義には投稿できない", async () => {
    const c = await login();
    const { offering } = await createOffering({ started: false });
    const r = await submitReview(c, offering.id);
    expect(r.status).toBe(422);
  });

  it("明確な矛盾は 422、個人情報を含む自由記述は拒否", async () => {
    const c = await login();
    const { offering } = await createOffering();
    expect((await submitReview(c, offering.id, { attendanceFrequency: "NONE", attendanceMethods: ["LMS"] })).status).toBe(422);
    const pii = await submitReview(c, offering.id, { comment: "質問は st123456@shibaura-it.ac.jp へ" });
    expect(pii.status).toBe(422);
    expect(await getDb().review.count()).toBe(0);
  });

  it("自由記述は承認されるまで公開されない", async () => {
    const c = await login();
    const { offering } = await createOffering();
    const r = await submitReview(c, offering.id, { comment: "毎週の課題で理解が深まった。早めに取りかかるのがおすすめ。" });
    expect(r.json.commentStatus).toBe("PENDING");
  });
});

describe("投稿の管理（編集・削除）", () => {
  it("シークレット不一致と存在しない ID は同じ 403", async () => {
    const c = await login();
    const { offering } = await createOffering();
    const r = await submitReview(c, offering.id);
    const wrong = await c.call(manageRoute.POST, { params: { id: r.json.reviewId }, body: { managementSecret: "x".repeat(43) } });
    const missing = await c.call(manageRoute.POST, { params: { id: crypto.randomUUID() }, body: { managementSecret: r.json.managementSecret } });
    expect(wrong.status).toBe(403);
    expect(missing.status).toBe(403);
    expect(wrong.json).toEqual(missing.json);
  });

  it("別の匿名セッションからでもシークレットがあれば管理できる（セッションと投稿を結び付けない）", async () => {
    const c = await login();
    const { offering } = await createOffering();
    const r = await submitReview(c, offering.id);
    const other = await login(new TestClient("198.51.100.77"));
    const s = await other.call<{ review: { id: string; editVersion: number } }>(manageRoute.POST, { params: { id: r.json.reviewId }, body: { managementSecret: r.json.managementSecret } });
    expect(s.status).toBe(200);
    expect(s.json.review.id).toBe(r.json.reviewId);
  });

  it("同じ版からの同時編集は一方が 409", async () => {
    const c = await login();
    const { offering } = await createOffering();
    const r = await submitReview(c, offering.id);
    const patch = (difficulty: number) =>
      c.call(reviewRoute.PATCH, {
        method: "PATCH",
        params: { id: r.json.reviewId },
        body: { ...validFields({ perceivedDifficulty: difficulty }), managementSecret: r.json.managementSecret, editVersion: 1 },
      });
    const [a, b] = await Promise.all([patch(2), patch(4)]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    const review = await getDb().review.findUniqueOrThrow({ where: { id: r.json.reviewId } });
    expect(review.editVersion).toBe(2);
  });

  it("成績を未定から確定に更新できる", async () => {
    const c = await login();
    const { offering } = await createOffering();
    const r = await submitReview(c, offering.id, { gradingStatus: "NOT_YET", acquiredGrade: "PENDING" });
    const u = await c.call(reviewRoute.PATCH, {
      method: "PATCH",
      params: { id: r.json.reviewId },
      body: { ...validFields({ acquiredGrade: "B" }), managementSecret: r.json.managementSecret, editVersion: 1 },
    });
    expect(u.status).toBe(200);
    expect((await getDb().review.findUniqueOrThrow({ where: { id: r.json.reviewId } })).acquiredGrade).toBe("B");
  });

  it("削除すると公開一覧と統計から直ちに除外される", async () => {
    const { offering } = await createOffering();
    await insertPublishedReviews(offering.id, 10, (i) => ({ perceivedDifficulty: (i % 3) + 2 }));
    const c = await login();
    const mine = await submitReview(c, offering.id, { perceivedDifficulty: 5 });
    expect(mine.json.status).toBe("PUBLISHED");
    await runStatisticsSnapshot();
    const before = await c.call<{ statistics: { overall: { available: boolean; reviewCountBand: string } } }>(statsRoute.GET, { params: { id: offering.id } });
    expect(before.json.statistics.overall.available).toBe(true);
    expect(before.json.statistics.overall.reviewCountBand).toBe("10〜19件");

    const del = await c.call(reviewRoute.DELETE, { method: "DELETE", params: { id: mine.json.reviewId }, body: { managementSecret: mine.json.managementSecret } });
    expect(del.status).toBe(200);
    expect(await getDb().review.findUnique({ where: { id: mine.json.reviewId } })).toBeNull();

    // 10 件（公開閾値ちょうど）から自分の 1 件を除いた集計に即時更新されている
    const after = await c.call<{ statistics: { overall: { available: boolean } } }>(statsRoute.GET, { params: { id: offering.id } });
    expect(after.json.statistics.overall.available).toBe(true);
    const internal = await getDb().courseStatistic.findUniqueOrThrow({ where: { statKey: `OFFERING:${offering.id}:ALL:INTERNAL` } });
    expect(JSON.stringify(internal.payload)).not.toContain(mine.json.reviewId);
  });
});

describe("公開レビュー一覧", () => {
  it("公開済みが 10 件未満なら一覧を出さない", async () => {
    const { offering } = await createOffering();
    await insertPublishedReviews(offering.id, 9);
    const c = await login();
    const r = await c.call<{ available: boolean; items: unknown[] }>(listRoute.GET, { params: { id: offering.id } });
    expect(r.json.available).toBe(false);
    expect(r.json.items).toEqual([]);
  });

  it("GPA 帯・成績・日付・品質スコアを個別レビューに含めない", async () => {
    const { offering } = await createOffering();
    await insertPublishedReviews(offering.id, 12, (i) => ({ comment: i === 0 ? "承認済みの自由記述です。" : undefined }));
    // 一覧はスナップショットの構成員のみを表示する（監査 ANON-03）
    await runStatisticsSnapshot();
    const c = await login();
    const r = await c.call<{ available: boolean; items: Record<string, unknown>[] }>(listRoute.GET, { params: { id: offering.id } });
    expect(r.json.available).toBe(true);
    const text = JSON.stringify(r.json.items);
    for (const k of ["gpaBand", "acquiredGrade", "createdDate", "updatedDate", "qualityScore", "scoringVersion", "editVersion"]) {
      expect(text).not.toContain(`"${k}"`);
    }
  });
});
