import { describe, expect, it } from "vitest";
import * as coursesRoute from "@/app/api/courses/route";
import * as formSessionRoute from "@/app/api/reviews/form-session/route";
import * as manageRoute from "@/app/api/reviews/[id]/manage-status/route";
import * as preferencesRoute from "@/app/api/session/preferences/route";
import * as requestOtpRoute from "@/app/api/auth/request-otp/route";
import * as statsRoute from "@/app/api/offerings/[id]/statistics/route";
import { createOffering, login } from "../helpers/flows";
import { TestClient } from "../helpers/http";

describe("リクエストの検証", () => {
  it("更新系は Origin が一致しなければ 403（欠落も拒否）", async () => {
    const c = new TestClient();
    expect((await c.call(requestOtpRoute.POST, { body: { email: "st100001@shibaura-it.ac.jp" }, origin: "https://evil.example.com" })).status).toBe(403);
    expect((await c.call(requestOtpRoute.POST, { body: { email: "st100001@shibaura-it.ac.jp" }, origin: null })).status).toBe(403);
    expect((await c.call(requestOtpRoute.POST, { body: { email: "st100001@shibaura-it.ac.jp" }, origin: "http://localhost:3000.evil.com" })).status).toBe(403);
  });

  it("セッションを使う更新系は CSRF トークン必須", async () => {
    const c = await login();
    expect((await c.call(preferencesRoute.PATCH, { method: "PATCH", body: { gpaBand: "NO_GPA" }, csrf: null })).status).toBe(403);
    expect((await c.call(preferencesRoute.PATCH, { method: "PATCH", body: { gpaBand: "NO_GPA" }, csrf: "x".repeat(43) })).status).toBe(403);
    expect((await c.call(preferencesRoute.PATCH, { method: "PATCH", body: { gpaBand: "NO_GPA" } })).status).toBe(200);
  });

  it("JSON 以外（text/plain・multipart・フォーム）は 415", async () => {
    const c = new TestClient();
    for (const ct of ["text/plain", "multipart/form-data; boundary=x", "application/x-www-form-urlencoded"]) {
      const r = await c.call(requestOtpRoute.POST, { rawBody: "email=x", headers: { "content-type": ct } });
      expect(r.status).toBe(415);
    }
  });

  it("サイズ上限を超えるボディは 413", async () => {
    const c = new TestClient();
    const r = await c.call(requestOtpRoute.POST, { rawBody: JSON.stringify({ email: "a".repeat(5000) }) });
    expect(r.status).toBe(413);
  });

  it("未知のフィールドは 422（mass assignment 防止）", async () => {
    const c = await login();
    const { offering } = await createOffering();
    const r = await c.call(formSessionRoute.POST, { body: { offeringId: offering.id, status: "PUBLISHED" } });
    expect(r.status).toBe(422);
  });

  it("不正な ID は 404、他人のレビューの状態は 403（列挙不可）", async () => {
    const c = await login();
    expect((await c.call(statsRoute.GET, { params: { id: "../../etc/passwd" } })).status).toBe(404);
    expect((await c.call(statsRoute.GET, { params: { id: "1 OR 1=1" } })).status).toBe(404);
    expect((await c.call(manageRoute.POST, { params: { id: crypto.randomUUID() }, body: { managementSecret: "a".repeat(43) } })).status).toBe(403);
  });

  it("未認証では講義情報を取得できない", async () => {
    expect((await new TestClient().call(coursesRoute.GET, { path: "/api/courses" })).status).toBe(401);
  });

  it("API 応答は共有キャッシュ禁止・nosniff", async () => {
    const r = await new TestClient().call(coursesRoute.GET, { path: "/api/courses" });
    expect(r.headers.get("cache-control")).toBe("private, no-store");
    expect(r.headers.get("x-content-type-options")).toBe("nosniff");
  });

  it("SQL インジェクション的な検索語・LIKE ワイルドカードを文字どおりに扱う", async () => {
    const c = await login();
    await createOffering({ courseCode: "SQLI01" });
    for (const q of ["' OR 1=1 --", "%' UNION SELECT * FROM reviews --", "\\'; DROP TABLE reviews; --", "%_%", "%", "_"]) {
      const r = await c.call<{ items: unknown[]; total: number }>(coursesRoute.GET, { path: `/api/courses?q=${encodeURIComponent(q)}` });
      expect(r.status).toBe(200);
      expect(r.json.total).toBe(0);
    }
    const ok = await c.call<{ total: number }>(coursesRoute.GET, { path: `/api/courses?q=${encodeURIComponent("sqli0")}` });
    expect(ok.json.total).toBe(1);
  });

  it("検索のページサイズ上限を超える要求は拒否", async () => {
    const c = await login();
    expect((await c.call(coursesRoute.GET, { path: "/api/courses?pageSize=10000" })).status).toBe(422);
  });
});
