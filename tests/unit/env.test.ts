import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseEnv, validateSecrets } from "@/lib/config/env";
import { validateUniversityEmail } from "@/lib/validation/email";

const NAMES = [
  "OTP_HMAC_SECRET",
  "EMAIL_RATE_LIMIT_SECRET",
  "IP_RATE_LIMIT_SECRET",
  "SESSION_HMAC_SECRET",
  "ISSUANCE_TAG_SECRET",
  "REVIEW_RECEIPT_SECRET",
  "REPORT_NULLIFIER_SECRET",
  "ADMIN_SESSION_SECRET",
];
const strong = () => Object.fromEntries(NAMES.map((n) => [n, randomBytes(32).toString("base64url")]));

function prodEnv(overrides: Record<string, string> = {}) {
  return {
    NODE_ENV: "production",
    APP_ORIGIN: "https://reviews.example.org",
    DATABASE_URL: "postgresql://u:p@db:5432/x",
    REDIS_URL: "redis://redis:6379",
    MAIL_FROM_ADDRESS: "no-reply@example.org",
    ADMIN_AUTH_CONFIG: JSON.stringify({ rpId: "reviews.example.org", rpName: "x", origin: "https://reviews.example.org" }),
    ...strong(),
    ...overrides,
  } as NodeJS.ProcessEnv;
}

describe("環境変数の検証（本番では fail-closed）", () => {
  it("十分な強度の独立した鍵なら起動できる", () => {
    const env = parseEnv(prodEnv());
    expect(env.studentVerificationMode).toBe("domain_only");
    // 学生パターン未確認の本番では学生機能を無効化
    expect(env.studentFeaturesEnabled).toBe(false);
  });

  it("NODE_ENV の未設定を拒否（開発用の緩い検証に落ちない。監査 ENV-01）", () => {
    const { NODE_ENV: _omit, ...env } = prodEnv();
    void _omit;
    expect(() => parseEnv(env as NodeJS.ProcessEnv)).toThrow(/NODE_ENV/);
  });

  it("鍵の未設定を拒否", () => {
    expect(() => parseEnv(prodEnv({ OTP_HMAC_SECRET: "" }))).toThrow(/OTP_HMAC_SECRET is not set/);
  });

  it("短い鍵を拒否", () => {
    expect(() => parseEnv(prodEnv({ SESSION_HMAC_SECRET: "c2hvcnQ" }))).toThrow(/at least 32 bytes/);
  });

  it("開発用・プレースホルダ値を拒否", () => {
    for (const v of ["dev-" + "a".repeat(60), "changeme" + "b".repeat(60), "test-" + "c".repeat(60), "placeholder" + "d".repeat(60)]) {
      expect(() => parseEnv(prodEnv({ ISSUANCE_TAG_SECRET: v }))).toThrow(/development\/placeholder/);
    }
  });

  it("用途間の鍵の使い回しを拒否", () => {
    const s = randomBytes(32).toString("base64url");
    expect(() => parseEnv(prodEnv({ OTP_HMAC_SECRET: s, SESSION_HMAC_SECRET: s }))).toThrow(/reuses the same value/);
    expect(validateSecrets({ ...strong(), REVIEW_RECEIPT_SECRET: "same-value-xxxxxxxxx", REPORT_NULLIFIER_SECRET: "same-value-xxxxxxxxx" }, false).join()).toMatch(/reuses/);
  });

  it("本番の http オリジンを拒否（ループバックのみ例外）", () => {
    expect(() =>
      parseEnv(prodEnv({ APP_ORIGIN: "http://reviews.example.org", ADMIN_AUTH_CONFIG: JSON.stringify({ rpId: "x", rpName: "x", origin: "http://reviews.example.org" }) })),
    ).toThrow(/https/);
    expect(() => parseEnv(prodEnv({ APP_ORIGIN: "http://localhost:3000", ADMIN_AUTH_CONFIG: JSON.stringify({ rpId: "localhost", rpName: "x", origin: "http://localhost:3000" }) }))).not.toThrow();
  });

  it("管理者 WebAuthn の origin が APP_ORIGIN と異なれば拒否", () => {
    expect(() => parseEnv(prodEnv({ ADMIN_AUTH_CONFIG: JSON.stringify({ rpId: "x", rpName: "x", origin: "https://other.example.org" }) }))).toThrow(/ADMIN_AUTH_CONFIG.origin/);
  });

  it("本番でプライバシー閾値の引き下げを拒否", () => {
    expect(() => parseEnv(prodEnv({ PRIVACY_MIN_GROUP_SIZE: "5" }))).toThrow(/PRIVACY_MIN_GROUP_SIZE/);
    expect(() => parseEnv(prodEnv({ PRIVACY_MIN_CELL_SIZE: "2" }))).toThrow(/PRIVACY_MIN_CELL_SIZE/);
  });

  it("SMTP の利用者名とパスワードは両方そろえる", () => {
    expect(() => parseEnv(prodEnv({ SMTP_USER: "apikey" }))).toThrow(/SMTP_USER and SMTP_PASSWORD/);
    expect(() => parseEnv(prodEnv({ SMTP_PASSWORD: "x".repeat(40) }))).toThrow(/SMTP_USER and SMTP_PASSWORD/);
    expect(parseEnv(prodEnv({ SMTP_USER: "apikey", SMTP_PASSWORD: "x".repeat(40) })).SMTP_USER).toBe("apikey");
  });

  it("sit.syllabus-review.com の雛形は、秘密鍵と <...> を埋めれば起動条件を満たす", () => {
    const vars: Record<string, string> = {};
    for (const line of readFileSync("deploy/env.production.sit.example", "utf8").split("\n")) {
      const m = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
      if (m) vars[m[1]!] = m[2]!.replace(/^'(.*)'$/, "$1");
    }
    const filled = Object.fromEntries(Object.entries(vars).map(([k, v]) => [k, v.includes("<") ? "filled-value" : v]));
    const env = parseEnv({ ...filled, ...strong() } as NodeJS.ProcessEnv);
    expect(env.APP_ORIGIN).toBe("https://sit.syllabus-review.com");
    expect(env.adminAuth.rpId).toBe("sit.syllabus-review.com");
    expect(env.MAIL_FROM_ADDRESS.endsWith("@sit.syllabus-review.com")).toBe(true);
    // 学生用アドレスの形式（D-27）が設定済みのため、学生機能は有効
    expect(env.studentFeaturesEnabled).toBe(true);
    expect(env.PRIVACY_MIN_GROUP_SIZE).toBeGreaterThanOrEqual(10);

    // 形式：学部学科の英字 2 文字＋番号 5 桁（以下は架空のアドレス）
    const policy = { allowedDomain: env.ALLOWED_EMAIL_DOMAIN, studentPattern: env.studentPattern, requireStudentPattern: true };
    for (const ok of ["ab12345", "zz00001", "AB12345"]) {
      expect(validateUniversityEmail(`${ok}@shibaura-it.ac.jp`, policy).ok).toBe(true);
    }
    for (const ng of ["ab1234", "ab123456", "abc12345", "a123456", "12ab345", "taro.yamada", "ab-12345", "office"]) {
      const r = validateUniversityEmail(`${ng}@shibaura-it.ac.jp`, policy);
      expect(r.ok ? "accepted" : r.reason).toBe("NOT_STUDENT_FORMAT");
    }
    expect(validateUniversityEmail("ab12345@example.ac.jp", policy).ok).toBe(false);
    // 公式資料の教職員の形式（専任教員：氏名、非常勤講師・職員：i＋数字、苗字.名前.英字数字）は学生形式に一致しない
    for (const staff of ["shibataro", "i1234567", "i12345", "i123456", "shibaura.taro.a1"]) {
      const r = validateUniversityEmail(`${staff}@shibaura-it.ac.jp`, policy);
      expect(r.ok ? "accepted" : r.reason).toBe("NOT_STUDENT_FORMAT");
    }
    // 別名ドメイン（@sic.）は拒否する：同じメールボックスに 2 つのアドレスを与えると、発行記録の上限が 2 倍になる
    const sic = validateUniversityEmail("ab12345@sic.shibaura-it.ac.jp", policy);
    expect(sic.ok ? "accepted" : sic.reason).toBe("DOMAIN_NOT_ALLOWED");
  });

  it("学生パターンはアンカー必須", () => {
    expect(() => parseEnv(prodEnv({ STUDENT_EMAIL_LOCAL_PART_PATTERN: "st[0-9]+" }))).toThrow(/anchored/);
    const env = parseEnv(prodEnv({ STUDENT_EMAIL_LOCAL_PART_PATTERN: "^st[0-9]{6}$" }));
    expect(env.studentVerificationMode).toBe("pattern");
    expect(env.studentFeaturesEnabled).toBe(true);
  });

  it("開発環境でも 16 文字未満の鍵は拒否", () => {
    expect(validateSecrets({ ...strong(), OTP_HMAC_SECRET: "short" }, false).join()).toMatch(/too short/);
  });
});
