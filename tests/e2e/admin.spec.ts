import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";

test.describe("管理者（パスキー）", () => {
  test("未認証では管理画面に入れない", async ({ page }) => {
    await page.goto("/admin");
    await expect(page).toHaveURL(/\/admin\/login/);
  });

  test("登録トークンでパスキーを登録し、ログインして審査できる", async ({ page }) => {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("WebAuthn.enable");
    await cdp.send("WebAuthn.addVirtualAuthenticator", {
      options: { protocol: "ctap2", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true },
    });
    const token = readFileSync("test-results/.e2e-admin-token", "utf8").trim();

    await page.goto("/admin/enroll");
    await page.getByLabel(/登録トークン/).fill(token);
    await page.getByRole("button", { name: "パスキーを登録" }).click();
    await expect(page.getByRole("heading", { name: "ダッシュボード" })).toBeVisible();
    // 登録トークンは URL に含まれない
    expect(page.url()).not.toContain(token);

    // 管理画面には学生の個人情報を表示しない
    const body = await page.locator("body").innerText();
    expect(body).not.toMatch(/@shibaura-it\.ac\.jp/);

    // ログアウト → パスキーで再ログイン
    await page.getByRole("button", { name: "ログアウト" }).click();
    await expect(page).toHaveURL(/\/admin\/login/);
    await page.getByRole("button", { name: "パスキーでログイン" }).click();
    await expect(page.getByRole("heading", { name: "ダッシュボード" })).toBeVisible();

    // 同じトークンは再利用できない
    const ctx2 = await page.context().browser()!.newContext();
    const p2 = await ctx2.newPage();
    const cdp2 = await p2.context().newCDPSession(p2);
    await cdp2.send("WebAuthn.enable");
    await cdp2.send("WebAuthn.addVirtualAuthenticator", {
      options: { protocol: "ctap2", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true },
    });
    await p2.goto("/admin/enroll");
    await p2.getByLabel(/登録トークン/).fill(token);
    await p2.getByRole("button", { name: "パスキーを登録" }).click();
    await expect(p2.getByRole("alert").filter({ hasText: /\S/ })).toBeVisible();
    await ctx2.close();

    // 自由記述の審査キュー
    await page.getByRole("link", { name: "自由記述審査" }).click();
    await expect(page.getByRole("heading", { name: /自由記述審査/ })).toBeVisible();
    const approve = page.getByRole("button", { name: "記述を承認" }).first();
    if (await approve.isVisible()) {
      const before = await page.getByRole("heading", { name: /自由記述審査/ }).innerText();
      await approve.click();
      await expect(page.getByRole("heading", { name: /自由記述審査/ })).not.toHaveText(before);
    }

    // 監査ログ
    await page.getByRole("link", { name: "監査ログ" }).click();
    await expect(page.getByRole("heading", { name: "監査ログ" })).toBeVisible();
  });
});
