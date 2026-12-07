import { afterEach, describe, expect, it, vi } from "vitest";
import * as reportRoute from "@/app/api/reviews/[id]/report/route";
import { getRedis } from "@/server/redis/client";
import { createOffering, login, outbox, submitReview } from "../helpers/flows";
import { TestClient } from "../helpers/http";

const EMAIL = "st765432@shibaura-it.ac.jp";
const IP = "203.0.113.45";

async function fullFlow() {
  const c = await login(new TestClient(IP), EMAIL);
  const otp = outbox.at(-1)!.text.match(/\d{8}/)![0];
  const { offering } = await createOffering();
  const comment = "とても独特な表現のコメントで、ログに出てはいけない本文です。";
  const r = await submitReview(c, offering.id, { comment });
  await c.call(reportRoute.POST, { params: { id: r.json.reviewId }, body: { reason: "OTHER" } });
  return { c, otp, comment, secret: r.json.managementSecret, cookie: c.cookies.get("__Host-sit_session")!, csrf: c.csrf! };
}

describe("Redis の衛生", () => {
  it("すべてのキーに TTL があり、平文メール・IP・シークレットを含まない", async () => {
    const f = await fullFlow();
    const r = getRedis();
    const keys = await r.keys("*");
    expect(keys.length).toBeGreaterThan(3);
    for (const k of keys) {
      const ttl = await r.ttl(k);
      expect(ttl, `TTL missing: ${k}`).toBeGreaterThan(0);
      const type = await r.type(k);
      const value = type === "string" ? ((await r.get(k)) ?? "") : JSON.stringify(type === "hash" ? await r.hgetall(k) : await r.dump(k));
      const blob = `${k}\n${value}`;
      expect(blob).not.toContain(EMAIL);
      expect(blob).not.toContain("st765432");
      expect(blob).not.toContain(IP);
      expect(blob).not.toContain(f.secret);
      expect(blob).not.toContain(f.cookie);
      expect(blob).not.toContain(f.otp);
    }
  });
});

describe("ログへの漏えい", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    delete process.env.LOG_IN_TESTS;
  });

  it("メール・OTP・Cookie・シークレット・IP・本文をログに出さない", async () => {
    process.env.LOG_IN_TESTS = "1";
    const lines: string[] = [];
    for (const m of ["log", "info", "warn", "error"] as const) vi.spyOn(console, m).mockImplementation((...a: unknown[]) => void lines.push(a.map(String).join(" ")));
    const f = await fullFlow();
    const out = lines.join("\n");
    expect(lines.length).toBeGreaterThan(3);
    for (const s of [EMAIL, "st765432", f.otp, f.cookie, f.csrf, f.secret, IP, f.comment.slice(0, 10)]) expect(out).not.toContain(s);
  });
});
