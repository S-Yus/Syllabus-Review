import { describe, expect, it } from "vitest";
import { constantTimeEqual, encodeParts, generateOtp, hmacHex, isWellFormedToken, randomToken } from "@/lib/crypto";

describe("crypto", () => {
  it("OTP は常に 8 桁の数字（先頭 0 を保持）", () => {
    for (let i = 0; i < 2000; i++) expect(generateOtp()).toMatch(/^\d{8}$/);
  });

  it("OTP の先頭桁は 0〜9 に分布する（先頭 0 が欠落しない）", () => {
    const first = new Set(Array.from({ length: 3000 }, () => generateOtp()[0]));
    expect(first.has("0")).toBe(true);
    expect(first.size).toBe(10);
  });

  it("encodeParts は区切り文字による連結衝突を起こさない", () => {
    expect(encodeParts(["a:b", "c"]).equals(encodeParts(["a", "b:c"]))).toBe(false);
    expect(hmacHex("k", "l", ["ab", "c"])).not.toBe(hmacHex("k", "l", ["a", "bc"]));
  });

  it("用途ラベルが異なれば同じ鍵・入力でも HMAC が異なる（ドメイン分離）", () => {
    expect(hmacHex("k", "otp-v1", ["x"])).not.toBe(hmacHex("k", "session-v1", ["x"]));
  });

  it("constantTimeEqual は長さが異なっても例外を投げない", () => {
    expect(constantTimeEqual("abc", "abc")).toBe(true);
    expect(constantTimeEqual("abc", "abcd")).toBe(false);
    expect(constantTimeEqual("", "")).toBe(true);
  });

  it("トークン形式の検証", () => {
    const t = randomToken(32);
    expect(isWellFormedToken(t, 32, 32)).toBe(true);
    expect(isWellFormedToken(`${t}!`, 32, 32)).toBe(false);
    expect(isWellFormedToken(123, 32, 32)).toBe(false);
    expect(isWellFormedToken(t.slice(1), 32, 32)).toBe(false);
  });
});
