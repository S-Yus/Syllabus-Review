/**
 * 独立監査：不正投稿耐性の再現テスト（docs/SECURITY_FINDINGS.md / docs/ALGORITHM_EVALUATION.md）。
 * 「KNOWN」で始まるテストは、匿名性の設計上意図して残る挙動を記録するもの（修正対象ではない）。
 * ABUSE-01 は D-26（学期ごとの発行記録＋匿名の投稿権）で修正し、修正後の挙動を表明するテストに置き換えた。
 */
import { randomToken } from "@/lib/crypto";
import { describe, expect, it, vi } from "vitest";
import * as requestOtpRoute from "@/app/api/auth/request-otp/route";
import * as reportRoute from "@/app/api/reviews/[id]/report/route";
import * as reviewRoute from "@/app/api/reviews/[id]/route";
import * as reviewsRoute from "@/app/api/reviews/route";
import * as formSessionRoute from "@/app/api/reviews/form-session/route";
import { getDb } from "@/server/db/client";
import { getRedis } from "@/server/redis/client";
import { RedisKeys } from "@/server/redis/keys";
import { dashboard } from "@/server/services/moderation-service";
import { termOfOffering } from "@/server/services/credential-service";
import { AUTOHIDE_CAP_REASON } from "@/server/services/report-service";
import { validFields } from "../helpers/fixtures";
import { CONFIRMATIONS, backdateFormSession, captureMail, createOffering, ensureCredential, insertPublishedReviews, login, proveFor, submitReview } from "../helpers/flows";
import { TestClient } from "../helpers/http";

describe("ABUSE-01 再認証による重複投稿", () => {
  it("修正後（D-26）：別の端末で再ログインしても、同じ開講クラスへの投稿は学期の再発行分を含めて 2 件まで", async () => {
    const a = await createOffering();
    const email = "st900001@shibaura-it.ac.jp";
    const c1 = await login(new TestClient("198.51.100.31"), email);
    expect((await submitReview(c1, a.offering.id)).status).toBe(200);
    // 2 回目以降は翌日を模擬する。Date.now をずらしても Redis の TTL は進まないため、24 時間の経過で
    // 自然に消えるレート制限カウンタ（rl:*）を消去して時間経過を再現する（ABUSE-05 の修正後は前日分も数えるため）
    const redis = getRedis();
    const clearOtpLimits = async () => {
      const rl = await redis.keys("rl:otp:*");
      if (rl.length) await redis.del(...rl);
    };
    await clearOtpLimits();
    const spy = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 86_400_000);
    try {
      // 端末の紛失を想定した再発行（学期 1 回まで）：新しい秘密で 1 件
      const c2 = await login(new TestClient("198.51.100.32"), email);
      expect((await submitReview(c2, a.offering.id)).status).toBe(200);
      await clearOtpLimits();
      // 3 台目：発行記録により投稿権を受け取れず、投稿できない
      const c3 = await login(new TestClient("198.51.100.33"), email);
      const reg = await ensureCredential(c3, termOfOffering(a.offering));
      expect(reg!.status).toBe(409);
      expect((await submitReview(c3, a.offering.id)).status).toBe(400);
    } finally {
      spy.mockRestore();
    }
    expect(await getDb().review.count({ where: { offeringId: a.offering.id } })).toBe(2);
  });
});

describe("ABUSE-05 OTP 要求のメール単位の制限は UTC の日付境界でリセットされない", () => {
  it("日付境界の直前・直後の連続要求は 60 秒ルールで拒否される", async () => {
    captureMail();
    const email = "st900002@shibaura-it.ac.jp";
    const c = new TestClient("198.51.100.33");
    const dayEnd = Math.floor(Date.now() / 86_400_000) * 86_400_000 + 86_400_000;
    const spy = vi.spyOn(Date, "now").mockReturnValue(dayEnd - 5_000);
    try {
      expect((await c.call(requestOtpRoute.POST, { body: { email } })).status).toBe(200);
      spy.mockReturnValue(dayEnd + 5_000);
      expect((await c.call(requestOtpRoute.POST, { body: { email } })).status).toBe(429);
    } finally {
      spy.mockRestore();
    }
  });
});

describe("ABUSE-02 編集で行動異常フラグを消して審査を回避できない", () => {
  it("短時間入力・連投のフラグは内容を変えない編集で消えず、品質スコアも上がらない", async () => {
    const a = await createOffering();
    const b = await createOffering();
    const c = await login(new TestClient("198.51.100.34"));
    expect((await submitReview(c, a.offering.id)).status).toBe(200);
    // 2 件目：入力時間を計測させたまま（遡らせない）即座に送信 → 短時間入力＋連投
    const fs = await c.call<{ formId: string; credentialTerm: string }>(formSessionRoute.POST, { body: { offeringId: b.offering.id } });
    const credential = await proveFor(c, fs.json.credentialTerm, b.offering.id, fs.json.formId);
    const res = await c.call<{ reviewId: string; managementSecret: string }>(reviewsRoute.POST, {
      body: { ...validFields(), offeringId: b.offering.id, formId: fs.json.formId, clientNonce: randomToken(32), confirmations: CONFIRMATIONS, credential },
    });
    expect(res.status, JSON.stringify(res.json)).toBe(200);
    const before = await getDb().review.findUniqueOrThrow({ where: { id: res.json.reviewId }, include: { flags: true } });
    const behaviorBefore = before.flags.filter((f) => ["SHORT_INPUT_DURATION", "RAPID_SUBMISSION"].includes(f.flagType));
    expect(behaviorBefore.length).toBeGreaterThan(0);

    const edit = await c.call(reviewRoute.PATCH, {
      method: "PATCH",
      params: { id: res.json.reviewId },
      body: { ...validFields(), managementSecret: res.json.managementSecret, editVersion: 1 },
    });
    expect(edit.status, JSON.stringify(edit.json)).toBe(200);
    const after = await getDb().review.findUniqueOrThrow({ where: { id: res.json.reviewId }, include: { flags: true } });
    expect(after.flags.filter((f) => ["SHORT_INPUT_DURATION", "RAPID_SUBMISSION"].includes(f.flagType)).length).toBe(behaviorBefore.length);
    expect(after.qualityScore).toBeLessThanOrEqual(before.qualityScore);
  });
});

describe("ABUSE-03 拒否された投稿で集中投稿カウンタを汚染し、正当な投稿を減点させられない", () => {
  it("自由記述の禁止内容で拒否された送信は burst カウンタに加算されない", async () => {
    const a = await createOffering();
    for (let s = 0; s < 4; s++) {
      const atk = await login(new TestClient(`198.51.100.${40 + s}`));
      for (let i = 0; i < 3; i++) {
        const r = await submitReview(atk, a.offering.id, { comment: "詳しくは https://example.com を見てください。とても良い授業でした。" });
        expect(r.status).toBe(422);
      }
    }
    const legit = await login(new TestClient("198.51.100.50"));
    const r = await submitReview(legit, a.offering.id);
    expect(r.status).toBe(200);
    const flags = await getDb().reviewFlag.findMany({ where: { reviewId: r.json.reviewId } });
    expect(flags.map((f) => f.reasonCode)).not.toContain("OFFERING_SUBMISSION_BURST");
  });
});

describe("ABUSE-04 通報の悪用（KNOWN：プライバシー優先の設計）", () => {
  it("KNOWN: 1 件の個人情報通報で承認済み自由記述が審査まで非表示になる", async () => {
    const a = await createOffering();
    await insertPublishedReviews(a.offering.id, 1, () => ({ comment: "課題は毎週あるが丁寧に解説してくれる授業でした。" }));
    const target = await getDb().review.findFirstOrThrow({ where: { offeringId: a.offering.id } });
    const c = await login(new TestClient("198.51.100.51"));
    const r = await c.call(reportRoute.POST, { params: { id: target.id }, body: { reason: "PERSONAL_INFORMATION" } });
    expect(r.status).toBe(200);
    const after = await getDb().review.findUniqueOrThrow({ where: { id: target.id } });
    expect(after.commentStatus).toBe("PENDING");
  });

  it("修正後：即時非表示はサイト全体で 1 時間あたりの上限まで。超過分は非表示にせず、管理画面で警告する", async () => {
    const a = await createOffering();
    await insertPublishedReviews(a.offering.id, 1, () => ({ comment: "課題は毎週あるが丁寧に解説してくれる授業でした。" }));
    const target = await getDb().review.findFirstOrThrow({ where: { offeringId: a.offering.id } });
    // 上限（20 件/時）に達した状態を作る
    const key = RedisKeys.rateLimit("report_autohide", "autohide_1h", "global");
    await getRedis().set(key, "20", "EX", 3600);
    const c = await login(new TestClient("198.51.100.54"));
    const r = await c.call(reportRoute.POST, { params: { id: target.id }, body: { reason: "PERSONAL_INFORMATION" } });
    expect(r.status).toBe(200);
    const after = await getDb().review.findUniqueOrThrow({ where: { id: target.id } });
    expect(after.commentStatus).toBe("APPROVED");
    const flag = await getDb().reviewFlag.findFirstOrThrow({ where: { reviewId: target.id, flagType: "USER_REPORT" } });
    expect(flag.reasonCode).toBe(AUTOHIDE_CAP_REASON);
    expect(flag.severity).toBe("HIGH");
    const d = await dashboard();
    expect(d.autoHideCapExceeded).toBe(1);
    expect(d.personalInfoReportsToday).toBe(1);
    // 計数キーはサイト全体で 1 つ（通報者・対象を含まない）で、TTL つき
    expect(await getRedis().ttl(key)).toBeGreaterThan(0);
  });
});

describe("RACE-01 同時投稿", () => {
  it("同一セッションから同一開講クラスへの並列投稿は 1 件だけ成功する", async () => {
    const a = await createOffering();
    const c = await login(new TestClient("198.51.100.52"));
    const forms: { formId: string; credential: Awaited<ReturnType<typeof proveFor>> }[] = [];
    for (let i = 0; i < 3; i++) {
      const fs = await c.call<{ formId: string; credentialTerm: string }>(formSessionRoute.POST, { body: { offeringId: a.offering.id } });
      await backdateFormSession(fs.json.formId, 120);
      // フォームごとに別の証明（メッセージが異なる）だが、nullifier は同じ
      forms.push({ formId: fs.json.formId, credential: await proveFor(c, fs.json.credentialTerm, a.offering.id, fs.json.formId) });
    }
    const results = await Promise.all(
      forms.map(({ formId, credential }) =>
        c.call(reviewsRoute.POST, {
          body: { ...validFields(), offeringId: a.offering.id, formId, clientNonce: randomToken(32), confirmations: CONFIRMATIONS, credential },
        }),
      ),
    );
    expect(results.filter((r) => r.status === 200).length).toBe(1);
    expect(await getDb().review.count({ where: { offeringId: a.offering.id } })).toBe(1);
  });

  it("同じフォームの二重送信は同じ結果を返し、レビューは 1 件のみ", async () => {
    const a = await createOffering();
    const c = await login(new TestClient("198.51.100.53"));
    const fs = await c.call<{ formId: string; credentialTerm: string }>(formSessionRoute.POST, { body: { offeringId: a.offering.id } });
    await backdateFormSession(fs.json.formId, 120);
    const nonce = randomToken(32);
    const credential = await proveFor(c, fs.json.credentialTerm, a.offering.id, fs.json.formId);
    const body = { ...validFields(), offeringId: a.offering.id, formId: fs.json.formId, clientNonce: nonce, confirmations: CONFIRMATIONS, credential };
    const [r1, r2] = await Promise.all([c.call(reviewsRoute.POST, { body }), c.call(reviewsRoute.POST, { body })]);
    expect([r1.status, r2.status].filter((s) => s === 200).length).toBeGreaterThanOrEqual(1);
    expect(await getDb().review.count({ where: { offeringId: a.offering.id } })).toBe(1);
  });
});
