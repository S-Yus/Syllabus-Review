import { describe, expect, it, vi } from "vitest";
import type * as CryptoModule from "@/lib/crypto";

vi.mock("@/lib/crypto", async (importOriginal) => {
  const mod = await importOriginal<typeof CryptoModule>();
  return { ...mod, generateOtp: () => "00012345" };
});

const { captureMail, lastOtp, studentEmail } = await import("../helpers/flows");
const { TestClient } = await import("../helpers/http");
const requestOtpRoute = await import("@/app/api/auth/request-otp/route");
const verifyOtpRoute = await import("@/app/api/auth/verify-otp/route");

describe("先頭 0 の OTP", () => {
  it("先頭 0 を保持したまま送信・照合できる（数値変換しない）", async () => {
    captureMail();
    const c = new TestClient();
    const r = await c.call<{ challengeId: string }>(requestOtpRoute.POST, { body: { email: studentEmail() } });
    expect(lastOtp()).toBe("00012345");
    const bad = await c.call(verifyOtpRoute.POST, { body: { challengeId: r.json.challengeId, otp: "12345" } });
    expect(bad.status).toBe(422);
    const ok = await c.call(verifyOtpRoute.POST, { body: { challengeId: r.json.challengeId, otp: "00012345" } });
    expect(ok.status).toBe(200);
  });
});
