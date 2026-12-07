import { NextRequest } from "next/server";
import { describe, expect, it } from "vitest";
import { proxy } from "@/proxy";

describe("セキュリティヘッダ", () => {
  const res = proxy(new NextRequest("http://localhost:3000/"));
  const csp = res.headers.get("content-security-policy") ?? "";

  it("CSP: nonce + strict-dynamic、外部スクリプト・埋め込み禁止", () => {
    expect(csp).toMatch(/script-src 'self' 'nonce-[A-Za-z0-9+/=]+' 'strict-dynamic'/);
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("base-uri 'none'");
    expect(csp).toContain("connect-src 'self'");
    expect(csp).not.toMatch(/script-src[^;]*https?:/);
  });

  it("nonce はリクエストごとに異なる", () => {
    const other = proxy(new NextRequest("http://localhost:3000/")).headers.get("content-security-policy");
    expect(other).not.toBe(csp);
  });

  it("その他のヘッダ", () => {
    expect(res.headers.get("x-frame-options")).toBe("DENY");
    expect(res.headers.get("referrer-policy")).toBe("no-referrer");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    expect(res.headers.get("x-robots-tag")).toMatch(/noindex/);
    expect(res.headers.get("permissions-policy")).toMatch(/camera=\(\)/);
  });
});
