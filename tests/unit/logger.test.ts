import { afterEach, describe, expect, it, vi } from "vitest";
import { logger } from "@/server/logger";

describe("ログに個人情報を出さない", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    delete process.env.LOG_IN_TESTS;
  });

  it("許可リスト外のキーは出力しない", () => {
    const out = logger._sanitize({ route: "/api/x", email: "st123456@shibaura-it.ac.jp", otp: "12345678", ip: "192.0.2.1", body: "{}" } as never);
    expect(out).toEqual({ route: "/api/x" });
  });

  it("許可キーでも個人情報らしき値は伏せる", () => {
    expect(logger._sanitize({ code: "st123456@shibaura-it.ac.jp" }).code).toBe("[redacted]");
    expect(logger._sanitize({ code: "12345678" }).code).toBe("[redacted]");
    expect(logger._sanitize({ code: "Bearer abc" }).code).toBe("[redacted]");
  });

  it("実際の出力行に機微情報が含まれない", () => {
    process.env.LOG_IN_TESTS = "1";
    const lines: string[] = [];
    vi.spyOn(console, "log").mockImplementation((l: string) => void lines.push(l));
    logger.info("auth.otp_requested", { route: "/api/auth/request-otp", email: "st123456@shibaura-it.ac.jp", cookie: "__Host-sit_session=abc" } as never);
    expect(lines.join("\n")).not.toMatch(/shibaura|__Host|abc/);
  });
});
