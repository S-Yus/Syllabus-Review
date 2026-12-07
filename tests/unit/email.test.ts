import { describe, expect, it } from "vitest";
import { validateUniversityEmail } from "@/lib/validation/email";

const opts = { allowedDomain: "shibaura-it.ac.jp", studentPattern: /^st[0-9]{6}$/, requireStudentPattern: false };

describe("大学メールの検証", () => {
  it.each([
    ["st123456@shibaura-it.ac.jp", true],
    ["ST123456@SHIBAURA-IT.AC.JP", true],
    ["  st123456@shibaura-it.ac.jp  ", true],
    ["st123456@sub.shibaura-it.ac.jp", false],
    ["st123456@shibaura-it.ac.jp.evil.example", false],
    ["st123456@evilshibaura-it.ac.jp", false],
    ["st123456@shibaura-it.ac.jp@evil.example", false],
    ["st123456+alias@shibaura-it.ac.jp", false],
    ["st123456@shibaura‐it.ac.jp", false], // 似た文字（U+2010）
    ["st123456@ѕhibaura-it.ac.jp", false], // キリル文字 ѕ
    ["st123456@shibaura-it.ac.jp\r\nBcc: x@example.com", false],
    ["st123456@xn--shibaura-it-9z3b.ac.jp", false], // Punycode
    ["ｓｔ123456@shibaura-it.ac.jp", false], // 全角英字
    ["st123456＠shibaura-it.ac.jp", false], // 全角 @
    ["st123456@shibaura-it.ac.jp.", false], // 末尾ドット
    ["st..123456@shibaura-it.ac.jp", false], // 連続ドット
    ["@shibaura-it.ac.jp", false],
    ["st123456", false],
    ["", false],
  ])("%s → %s", (input, ok) => {
    expect(validateUniversityEmail(input, opts).ok).toBe(ok);
  });

  it("正規化後の小文字アドレスを返す", () => {
    const r = validateUniversityEmail("ST123456@Shibaura-IT.ac.jp", opts);
    expect(r.ok && r.normalized).toBe("st123456@shibaura-it.ac.jp");
  });

  it("学生パターン一致を判定する（パターンは運営者設定。ここではテスト用の架空形式）", () => {
    const s = validateUniversityEmail("st123456@shibaura-it.ac.jp", opts);
    const staff = validateUniversityEmail("yamada@shibaura-it.ac.jp", opts);
    expect(s.ok && s.matchesStudentPattern).toBe(true);
    expect(staff.ok && staff.matchesStudentPattern).toBe(false);
  });

  it("学生パターン必須設定では学生形式以外を拒否する", () => {
    expect(validateUniversityEmail("yamada@shibaura-it.ac.jp", { ...opts, requireStudentPattern: true }).ok).toBe(false);
  });

  it("極端に長い入力を拒否する", () => {
    expect(validateUniversityEmail(`${"a".repeat(400)}@shibaura-it.ac.jp`, opts).ok).toBe(false);
  });
});
