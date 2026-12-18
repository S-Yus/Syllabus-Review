import { beforeEach, describe, expect, it } from "vitest";
import * as moderateRoute from "@/app/api/reviews/moderate-comment/route";
import * as reviewRoute from "@/app/api/reviews/[id]/route";
import * as listRoute from "@/app/api/offerings/[id]/reviews/route";
import * as statsRoute from "@/app/api/offerings/[id]/statistics/route";
import * as adminModRoute from "@/app/api/admin/moderation/route";
import * as adminSystemRoute from "@/app/api/admin/system/route";
import * as feedbackRoute from "@/app/api/admin/moderation/[id]/llm-feedback/route";
import { getDb } from "@/server/db/client";
import { getRedis } from "@/server/redis/client";
import { MockModerationProvider } from "@/server/moderation/providers/mock";
import type { CompletionRequest, ModerationProvider } from "@/server/moderation/providers/types";
import { resetModerationForTests } from "@/server/moderation/service";
import { validFields } from "../helpers/fixtures";
import { adminClient, createOffering, login, submitReview } from "../helpers/flows";

/** モックの判定器を包み、推論サーバーに渡った内容を記録する */
class CapturingProvider implements ModerationProvider {
  readonly kind = "mock" as const;
  readonly requests: CompletionRequest[] = [];
  down = false;
  private readonly inner = new MockModerationProvider();
  identity() {
    return { provider: "mock", name: "mock-model", revision: "test", quantization: "", sha256: "" };
  }
  async complete(req: CompletionRequest) {
    this.requests.push(req);
    if (this.down) throw Object.assign(new Error("down"), { kind: "NETWORK" });
    return this.inner.complete(req);
  }
  async health() {
    return !this.down;
  }
}

let llm: CapturingProvider;
beforeEach(() => {
  llm = new CapturingProvider();
  resetModerationForTests(llm);
});

const ATTACK = "この教授は無能だ。説明も下手。";
const LEGIT = "説明が分かりにくく、課題も毎週多かった。評価基準も不透明だった。";

describe("投稿前確認 API", () => {
  it("正当な批判は ALLOW、人格攻撃は修正依頼（引用・理由・修正案を返す）", async () => {
    const c = await login();
    const ok = await c.call<{ decision: string; mustRevise: boolean }>(moderateRoute.POST, { body: { comment: LEGIT } });
    expect(ok.status).toBe(200);
    expect(ok.json.decision).toBe("ALLOW");
    expect(ok.json.mustRevise).toBe(false);

    const ng = await c.call<{ decision: string; mustRevise: boolean; violations: { quote: string }[]; canRequestHumanReview: boolean }>(moderateRoute.POST, {
      body: { comment: ATTACK },
    });
    expect(ng.json.decision).toBe("REQUEST_REVISION");
    expect(ng.json.mustRevise).toBe(true);
    expect(ng.json.canRequestHumanReview).toBe(true);
  });

  it("明確な個人情報は LLM に送らずに投稿不可（管理者確認でも通さない）", async () => {
    const c = await login();
    const r = await c.call<{ decision: string; canRequestHumanReview: boolean; checkedBy: string }>(moderateRoute.POST, {
      body: { comment: "質問は taro@example.com まで。課題が多い。" },
    });
    expect(r.json.decision).toBe("BLOCK");
    expect(r.json.checkedBy).toBe("RULES");
    expect(r.json.canRequestHumanReview).toBe(false);
    expect(llm.requests).toHaveLength(0);
  });

  it("推論サーバーには本文とガイドラインだけを送る（GPA帯・成績・セッション・メール・他のレビューを含めない）", async () => {
    const c = await login();
    const { offering } = await createOffering();
    await submitReview(c, offering.id, { comment: LEGIT, gpaBand: "FROM_3_0_TO_3_4", acquiredGrade: "A" });
    expect(llm.requests.length).toBeGreaterThan(0);
    const all = JSON.stringify(llm.requests.map((r) => ({ system: r.system, user: r.user })));
    for (const forbidden of ["FROM_3_0_TO_3_4", "shibaura-it.ac.jp", "st0", offering.id, c.cookies.get("__Host-sit_session") ?? "no-cookie", c.csrf ?? "no-csrf"]) {
      expect(all.includes(forbidden), forbidden).toBe(false);
    }
    const u = llm.requests[0]!.user;
    const user = JSON.parse(u.slice(u.indexOf("{"), u.lastIndexOf("}") + 1)) as Record<string, unknown>;
    expect(Object.keys(user)).toEqual(["review_text"]);
  });

  it("本文・修正案は Redis に保存しない（判定だけを短時間保持し、TTL がある）", async () => {
    const c = await login();
    await c.call(moderateRoute.POST, { body: { comment: ATTACK } });
    const r = getRedis();
    const keys = await r.keys("modres:*");
    expect(keys).toHaveLength(1);
    const raw = (await r.get(keys[0]!))!;
    expect(raw).not.toContain("無能");
    expect(raw).not.toContain("説明");
    expect(await r.ttl(keys[0]!)).toBeGreaterThan(0);
    expect(keys[0]).not.toContain(c.cookies.get("__Host-sit_session") ?? "x");
  });
});

describe("投稿時の強制", () => {
  it("修正依頼の記述は、管理者確認を求めない限り 422（構造化データも登録されない）", async () => {
    const c = await login();
    const { offering } = await createOffering();
    const r = await submitReview(c, offering.id, { comment: ATTACK });
    expect(r.status).toBe(422);
    expect((r.json as unknown as { error: { code: string } }).error.code).toBe("COMMENT_REVISION_REQUIRED");
    expect(await getDb().review.count({ where: { offeringId: offering.id } })).toBe(0);
  });

  it("管理者確認を求めれば投稿でき、記述は PENDING。品質スコアは記述の判定で変わらない", async () => {
    const c1 = await login();
    const c2 = await login();
    const { offering } = await createOffering();
    const flagged = await c1.call<{ reviewId: string; commentStatus: string; status: string }>(
      (await import("@/app/api/reviews/route")).POST,
      await (async () => {
        const fs = await c1.call<{ formId: string; credentialTerm: string }>((await import("@/app/api/reviews/form-session/route")).POST, { body: { offeringId: offering.id } });
        const { backdateFormSession, CONFIRMATIONS, proveFor } = await import("../helpers/flows");
        await backdateFormSession(fs.json.formId, 120);
        const credential = await proveFor(c1, fs.json.credentialTerm, offering.id, fs.json.formId);
        const { randomToken } = await import("@/lib/crypto");
        return {
          body: {
            ...validFields({ comment: ATTACK }),
            offeringId: offering.id,
            formId: fs.json.formId,
            clientNonce: randomToken(32),
            confirmations: CONFIRMATIONS,
            commentHumanReviewRequested: true,
            credential,
          },
        };
      })(),
    );
    expect(flagged.status).toBe(200);
    expect(flagged.json.commentStatus).toBe("PENDING");
    const clean = await submitReview(c2, offering.id, { comment: LEGIT });
    expect(clean.status).toBe(200);

    const db = getDb();
    const a = await db.review.findUniqueOrThrow({ where: { id: flagged.json.reviewId }, include: { commentModeration: true } });
    const b = await db.review.findUniqueOrThrow({ where: { id: clean.json.reviewId }, include: { commentModeration: true } });
    expect(a.qualityScore).toBe(b.qualityScore);
    expect(a.status).toBe(b.status);
    expect(a.commentModeration).toMatchObject({ decision: "REQUEST_REVISION", source: "LLM", humanReviewRequested: true, categories: ["PERSONAL_ATTACK"] });
    // 監査記録に本文・引用・修正案・時刻を持たない
    expect(Object.keys(a.commentModeration!).sort()).toEqual(
      [
        "adminCategories",
        "adminDecision",
        "adminVerdict",
        "categories",
        "decision",
        "humanReviewRequested",
        "modelName",
        "modelRevision",
        "policyVersion",
        "promptVersion",
        "reviewId",
        "rulesVersion",
        "severity",
        "source",
      ].sort(),
    );
  });

  it("個人情報を含む記述は管理者確認を求めても 422", async () => {
    const c = await login();
    const { offering } = await createOffering();
    const r = await submitReview(c, offering.id, { comment: "連絡先 090-1234-5678。課題は多い。" });
    expect(r.status).toBe(422);
  });

  it("LLM 停止中も構造化された投稿・閲覧・統計は動き、記述は未確認のまま自動公開しない", async () => {
    llm.down = true;
    const c = await login();
    const { offering } = await createOffering();
    const r = await submitReview(c, offering.id, { comment: LEGIT });
    expect(r.status).toBe(200);
    expect(r.json.commentStatus).toBe("PENDING");
    const rec = await getDb().commentModeration.findUniqueOrThrow({ where: { reviewId: r.json.reviewId } });
    expect(rec.source).toBe("UNAVAILABLE");
    expect(rec.decision).toBe("HUMAN_REVIEW");
    const anon = await login();
    expect((await anon.call(listRoute.GET, { params: { id: offering.id } })).status).toBe(200);
    expect((await anon.call(statsRoute.GET, { params: { id: offering.id } })).status).toBe(200);
  });

  it("停止スイッチで LLM を呼ばず、全件を管理者確認に回す", async () => {
    const { client: admin } = await adminClient();
    const off = await admin.call(adminSystemRoute.POST, { body: { action: "llm_moderation_disable", reasonCode: "OTHER" } });
    expect(off.status).toBe(200);
    const c = await login();
    const { offering } = await createOffering();
    const r = await submitReview(c, offering.id, { comment: LEGIT });
    expect(r.status).toBe(200);
    expect(r.json.commentStatus).toBe("PENDING");
    expect(llm.requests).toHaveLength(0);
    const overview = await admin.call<{ status: { enabled: boolean }; counts: { unauditedPending: number } }>(adminModRoute.GET, { path: "/api/admin/moderation?kind=llm" });
    expect(overview.json.status.enabled).toBe(false);
    expect(overview.json.counts.unauditedPending).toBe(1);
    await admin.call(adminSystemRoute.POST, { body: { action: "llm_moderation_enable", reasonCode: "OTHER" } });
  });

  it("壊れた出力・未知のカテゴリは再試行後に未確認扱い（自動で通さない）", async () => {
    const c = await login();
    const { offering } = await createOffering();
    const r = await submitReview(c, offering.id, { comment: "MOCK_BROKEN_JSON 普通の感想。" });
    expect(r.status).toBe(200);
    expect(r.json.commentStatus).toBe("PENDING");
    expect(llm.requests.length).toBe(2);
  });

  it("編集で本文を変えると再確認し、変えなければ再確認しない", async () => {
    const c = await login();
    const { offering } = await createOffering();
    const created = await submitReview(c, offering.id, { comment: LEGIT });
    const before = llm.requests.length;
    const base = { ...validFields({ comment: LEGIT }), managementSecret: created.json.managementSecret };
    const same = await c.call<{ editVersion: number }>(reviewRoute.PATCH, { params: { id: created.json.reviewId }, body: { ...base, editVersion: 1 } });
    expect(same.status).toBe(200);
    expect(llm.requests.length).toBe(before);
    const changed = await c.call<{ code?: string }>(reviewRoute.PATCH, {
      params: { id: created.json.reviewId },
      body: { ...base, comment: ATTACK, editVersion: 2 },
    });
    expect(changed.status).toBe(422);
  });
});

describe("管理画面", () => {
  it("自由記述の審査一覧に自動確認の結果が出て、訂正を記録でき、誤判定統計に反映される", async () => {
    const c = await login();
    const { offering } = await createOffering();
    const r = await submitReview(c, offering.id, { comment: LEGIT });
    const { client: admin } = await adminClient();
    const q = await admin.call<{ items: { id: string; commentModeration: { decision: string; source: string } | null }[] }>(adminModRoute.GET, {
      path: "/api/admin/moderation?kind=comments",
    });
    const item = q.json.items.find((x) => x.id === r.json.reviewId)!;
    expect(item.commentModeration).toMatchObject({ decision: "ALLOW", source: "LLM" });
    const fb = await admin.call(feedbackRoute.POST, { params: { id: r.json.reviewId }, body: { verdict: "WRONG", decision: "REQUEST_REVISION", categories: ["PERSONAL_ATTACK"] } });
    expect(fb.status).toBe(200);
    const o = await admin.call<{ misjudgment: { explicitFeedback: { verdict: string; count: number }[] } }>(adminModRoute.GET, { path: "/api/admin/moderation?kind=llm" });
    expect(o.json.misjudgment.explicitFeedback).toContainEqual({ decision: "ALLOW", verdict: "WRONG", count: 1 });
  });
});
