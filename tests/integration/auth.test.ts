import { describe, expect, it } from "vitest";
import * as logoutRoute from "@/app/api/auth/logout/route";
import * as requestOtpRoute from "@/app/api/auth/request-otp/route";
import * as verifyOtpRoute from "@/app/api/auth/verify-otp/route";
import * as sessionRoute from "@/app/api/session/route";
import * as formSessionRoute from "@/app/api/reviews/form-session/route";
import { getEnv } from "@/lib/config/env";
import { getRedis } from "@/server/redis/client";
import { setMailProviderForTests } from "@/server/mail";
import { captureMail, createOffering, lastOtp, login, outbox, studentEmail } from "../helpers/flows";
import { TestClient } from "../helpers/http";

async function request(client: TestClient, email: string, previousChallengeId?: string) {
  return client.call<{ challengeId: string; error?: { code: string } }>(requestOtpRoute.POST, { body: { email, ...(previousChallengeId ? { previousChallengeId } : {}) } });
}
async function verify(client: TestClient, challengeId: string, otp: string) {
  return client.call<{ csrfToken?: string; studentFeatures?: boolean; error?: { code: string; details?: { remainingAttempts?: number } } }>(verifyOtpRoute.POST, {
    body: { challengeId, otp },
  });
}
const wrong = (otp: string) => String((Number(otp) + 1) % 100_000_000).padStart(8, "0");

describe("メール OTP 認証", () => {
  it("学生機能が無効（本番で学生形式が未確認）の間は認証メールを送らない（フェイルクローズ）", async () => {
    captureMail();
    const env = getEnv() as { studentFeaturesEnabled: boolean };
    const original = env.studentFeaturesEnabled;
    env.studentFeaturesEnabled = false;
    try {
      const c = new TestClient();
      const r = await request(c, studentEmail());
      expect(r.status).toBe(503);
      expect(r.json.error?.code).toBe("STUDENT_ONLY");
      expect(outbox).toHaveLength(0);
      // レート制限の窓も消費しない（送信前に拒否）
      const keys = await getRedis().keys("rl:*");
      expect(keys).toHaveLength(0);
    } finally {
      env.studentFeaturesEnabled = original;
    }
  });

  it("8 桁のコードを送信し、正しいコードでセッション Cookie を発行する", async () => {
    captureMail();
    const c = new TestClient();
    const email = studentEmail();
    const r = await request(c, email);
    expect(r.status).toBe(200);
    expect(outbox).toHaveLength(1);
    expect(outbox[0]!.to).toBe(email);
    const otp = lastOtp();
    expect(otp).toMatch(/^\d{8}$/);

    const v = await verify(c, r.json.challengeId, otp);
    expect(v.status).toBe(200);
    expect(v.json.studentFeatures).toBe(true);
    const setCookie = v.headers.getSetCookie().join("\n");
    expect(setCookie).toMatch(/__Host-sit_session=/);
    expect(setCookie).toMatch(/HttpOnly/);
    expect(setCookie).toMatch(/Secure/);
    expect(setCookie).toMatch(/SameSite=Lax/);
    expect(setCookie).toMatch(/Path=\//);
    expect(setCookie).not.toMatch(/Domain=/i);
    expect(setCookie).toMatch(/Max-Age=2592000/);

    const s = await c.call<{ authenticated: boolean }>(sessionRoute.GET);
    expect(s.json.authenticated).toBe(true);
  });

  it("使用済みコードは再利用できない", async () => {
    captureMail();
    const c = new TestClient();
    const r = await request(c, studentEmail());
    const otp = lastOtp();
    expect((await verify(c, r.json.challengeId, otp)).status).toBe(200);
    expect((await verify(new TestClient("198.51.100.11"), r.json.challengeId, otp)).status).toBe(400);
  });

  it("5 回失敗するとロックされ、正しいコードでも認証できない", async () => {
    captureMail();
    const c = new TestClient();
    const r = await request(c, studentEmail());
    const otp = lastOtp();
    for (let i = 0; i < 5; i++) {
      const v = await verify(c, r.json.challengeId, wrong(otp));
      expect(v.status).toBe(400);
    }
    const final = await verify(c, r.json.challengeId, otp);
    expect(final.status).toBe(400);
    expect(final.json.error?.code).toBe("OTP_LOCKED");
  });

  it("並列で正しいコードを送っても成功は 1 回だけ（原子的消費）", async () => {
    // 上限（5 回）を超える並列要求が混ざっても、上限内で予約された照合のうち 1 つは必ず成功する
    captureMail();
    const c = new TestClient();
    const r = await request(c, studentEmail());
    const otp = lastOtp();
    const results = await Promise.all(Array.from({ length: 8 }, (_, i) => verify(new TestClient(`198.51.100.${30 + i}`), r.json.challengeId, otp)));
    expect(results.filter((x) => x.status === 200)).toHaveLength(1);
  });

  it("上限内の誤り 4 回 + 並列の正解は 1 回だけ成功", async () => {
    captureMail();
    const c = new TestClient();
    const r = await request(c, studentEmail());
    const otp = lastOtp();
    for (let i = 0; i < 4; i++) await verify(c, r.json.challengeId, wrong(otp));
    const results = await Promise.all(Array.from({ length: 4 }, (_, i) => verify(new TestClient(`198.51.100.${60 + i}`), r.json.challengeId, otp)));
    expect(results.filter((x) => x.status === 200)).toHaveLength(1);
  });

  it("期限切れのコードは拒否（エラーは存在有無を区別しない）", async () => {
    captureMail();
    const c = new TestClient();
    const r = await request(c, studentEmail());
    const otp = lastOtp();
    const keys = await getRedis().keys("otp:*");
    for (const k of keys) await getRedis().pexpire(k, 1);
    await new Promise((res) => setTimeout(res, 20));
    const expired = await verify(c, r.json.challengeId, otp);
    const unknown = await verify(c, "A".repeat(22), otp);
    expect(expired.status).toBe(400);
    expect(unknown.status).toBe(400);
    expect(expired.json.error?.code).toBe(unknown.json.error?.code);
  });

  it("形式不正の OTP は試行回数を消費せず 422", async () => {
    captureMail();
    const c = new TestClient();
    const r = await request(c, studentEmail());
    expect((await verify(c, r.json.challengeId, "1234567")).status).toBe(422);
    expect((await verify(c, r.json.challengeId, "abcdefgh")).status).toBe(422);
    expect((await verify(c, r.json.challengeId, lastOtp())).status).toBe(200);
  });

  it("同一アドレスへの連続送信は 60 秒制限（429 + Retry-After）", async () => {
    captureMail();
    const c = new TestClient();
    const email = studentEmail();
    expect((await request(c, email)).status).toBe(200);
    const again = await request(c, email);
    expect(again.status).toBe(429);
    expect(Number(again.headers.get("retry-after"))).toBeGreaterThan(0);
  });

  it("再送時は前回のコードを無効化する", async () => {
    captureMail();
    const c = new TestClient();
    const email = studentEmail();
    const first = await request(c, email);
    const firstOtp = lastOtp();
    for (const k of await getRedis().keys("rl:*")) await getRedis().del(k); // 60 秒経過を模擬
    const second = await request(c, email, first.json.challengeId);
    expect(second.status).toBe(200);
    expect((await verify(c, first.json.challengeId, firstOtp)).status).toBe(400);
    expect((await verify(c, second.json.challengeId, lastOtp())).status).toBe(200);
  });

  it.each(["st100001@sub.shibaura-it.ac.jp", "st100001@shibaura-it.ac.jp.example.com", "st100001+x@shibaura-it.ac.jp", "someone@example.com"])(
    "大学ドメイン以外を拒否: %s",
    async (email) => {
      captureMail();
      const r = await request(new TestClient(), email);
      expect(r.status).toBe(422);
      expect(outbox).toHaveLength(0);
    },
  );

  it("メール送信失敗時は 502 とし、コードを残さない", async () => {
    setMailProviderForTests({ name: "fail", send: async () => Promise.reject(new Error("smtp down")) });
    const r = await request(new TestClient(), studentEmail());
    expect(r.status).toBe(502);
    expect(await getRedis().keys("otp:*")).toEqual([]);
  });

  it("学生形式でない大学アドレスは閲覧のみ（投稿系は 403）", async () => {
    const c = await login(new TestClient(), "staff.member@shibaura-it.ac.jp");
    const { offering } = await createOffering();
    const r = await c.call(formSessionRoute.POST, { body: { offeringId: offering.id } });
    expect(r.status).toBe(403);
  });

  it("ログアウトでサーバー側セッションを破棄する", async () => {
    const c = await login();
    const cookie = c.cookies.get("__Host-sit_session")!;
    expect((await c.call(logoutRoute.POST, { body: {} })).status).toBe(200);
    const replay = new TestClient();
    replay.cookies.set("__Host-sit_session", cookie);
    expect((await replay.call<{ authenticated: boolean }>(sessionRoute.GET)).json.authenticated).toBe(false);
  });

  it("Redis 停止時は fail-closed（503）", async () => {
    const { closeRedisForTests } = await import("@/server/redis/client");
    const { resetEnvCacheForTests } = await import("@/lib/config/env");
    const original = process.env.REDIS_URL;
    await closeRedisForTests();
    process.env.REDIS_URL = "redis://127.0.0.1:1/0";
    resetEnvCacheForTests();
    try {
      captureMail();
      const r = await request(new TestClient(), studentEmail());
      expect(r.status).toBe(503);
      expect(outbox).toHaveLength(0);
    } finally {
      await closeRedisForTests();
      process.env.REDIS_URL = original;
      resetEnvCacheForTests();
    }
  });
});
