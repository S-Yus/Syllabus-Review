import { expect, test } from "@playwright/test";

test("スマートフォン幅で横スクロールが発生しない", async ({ page }) => {
  for (const path of ["/", "/auth", "/legal/privacy", "/legal/anonymity"]) {
    await page.goto(path);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow, path).toBeLessThanOrEqual(1);
  }
  await page.goto("/auth");
  // 入力欄はタップしやすい高さ（40px 以上）
  const box = await page.getByLabel(/大学メールアドレス/).boundingBox();
  expect(box!.height).toBeGreaterThanOrEqual(40);
});
