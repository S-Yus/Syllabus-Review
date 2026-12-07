/**
 * UI/UX 監査用のスクリーンショット取得（架空データ・ローカル環境のみ）。
 *
 * 前提：E2E と同じ構成でアプリ（:3200）とメールシンク（:2526）が起動済み。
 *   npx tsx tests/e2e/support/mail-sink.ts &  npx tsx tests/e2e/support/start-app.ts &
 *   npx tsx scripts/audit/ux-screens.ts <courseIdLarge> <courseIdSmall> [outDir]
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { chromium, devices, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { fetchOtp, mailCount } from "../../tests/e2e/support/helpers";

const BASE = "http://localhost:3200";
const [largeCourse, smallCourse, outDir = "docs/audit-evidence/screenshots"] = process.argv.slice(2);
if (!largeCourse || !smallCourse) throw new Error("usage: ux-screens.ts <courseIdLarge> <courseIdSmall> [outDir]");
mkdirSync(outDir, { recursive: true });

const notes: Record<string, unknown>[] = [];
let emailSeq = 700000 + Math.floor(Math.random() * 99000);

async function login(page: Page) {
  const email = `st${emailSeq++}@shibaura-it.ac.jp`;
  await page.goto(`${BASE}/auth`);
  await page.getByLabel(/大学メールアドレス/).fill(email);
  const before = await mailCount(email);
  await page.getByRole("button", { name: /コードを送信|認証コードを送信/ }).click();
  const otp = await fetchOtp(email, before);
  await page.getByLabel(/認証コード/).fill(otp);
  await page.getByRole("button", { name: /^認証する|確認/ }).click();
  await page.getByRole("button", { name: "ログアウト" }).waitFor();
}

async function shot(page: Page, name: string, fullPage = false) {
  await page.waitForLoadState("networkidle").catch(() => undefined);
  await page.screenshot({ path: `${outDir}/${name}.png`, fullPage });
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  const h = await page.evaluate(() => document.documentElement.scrollHeight);
  notes.push({ name, url: page.url(), horizontalOverflowPx: overflow, pageHeightPx: h });
}

async function withContext(browser: Browser, opts: Parameters<Browser["newContext"]>[0], fn: (ctx: BrowserContext, page: Page) => Promise<void>) {
  const ctx = await browser.newContext({ ...opts, locale: "ja-JP", timezoneId: "Asia/Tokyo" });
  const page = await ctx.newPage();
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  try {
    await fn(ctx, page);
  } finally {
    if (errors.length) notes.push({ context: JSON.stringify(opts?.viewport ?? "device"), consoleErrors: errors.slice(0, 10) });
    await ctx.close();
  }
}

const VIEWS = {
  desktop: { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 },
  tablet: { ...devices["iPad (gen 7)"], deviceScaleFactor: 1 },
  mobile: { ...devices["iPhone 13"], deviceScaleFactor: 1 },
};

async function main() {
  const browser = await chromium.launch();
  for (const [vname, opts] of Object.entries(VIEWS)) {
    await withContext(browser, opts, async (_ctx, page) => {
      await page.goto(`${BASE}/`);
      await shot(page, `${vname}-01-home-anon`);
      await page.goto(`${BASE}/auth`);
      await shot(page, `${vname}-02-auth`);
      await login(page);
      await page.goto(`${BASE}/`);
      await shot(page, `${vname}-03-home-authed`);
      await page.goto(`${BASE}/search`);
      await shot(page, `${vname}-04-search-all`, true);
      await page.goto(`${BASE}/search?q=${encodeURIComponent("情報")}`);
      await shot(page, `${vname}-05-search-query`);
      await page.goto(`${BASE}/courses/${largeCourse}`);
      await shot(page, `${vname}-06-course-large`, true);
      await page.goto(`${BASE}/courses/${smallCourse}`);
      await shot(page, `${vname}-07-course-insufficient`, true);
      const reviewLink = page.getByRole("link", { name: /レビューを投稿|投稿する/ }).first();
      if (await reviewLink.count()) {
        await reviewLink.click();
        await shot(page, `${vname}-08-review-form`, vname === "mobile");
        // 未入力のまま送信 → エラー表示
        const submit = page.getByRole("button", { name: /投稿する|送信|確認/ }).last();
        if (await submit.count()) {
          await submit.click().catch(() => undefined);
          await shot(page, `${vname}-09-review-form-errors`);
        }
      } else notes.push({ name: `${vname}-08-review-form`, missing: "投稿リンクが見つからない" });
      await page.goto(`${BASE}/review/manage`);
      await shot(page, `${vname}-10-manage`);
      await page.goto(`${BASE}/settings`);
      await shot(page, `${vname}-11-settings`);
      await page.goto(`${BASE}/legal/anonymity`);
      await shot(page, `${vname}-12-legal-anonymity`);
      await page.goto(`${BASE}/does-not-exist`);
      await shot(page, `${vname}-13-404`);
    });
  }

  // キーボード操作：Tab で移動しフォーカスの可視性を確認
  await withContext(browser, VIEWS.desktop, async (_ctx, page) => {
    await login(page);
    await page.goto(`${BASE}/`);
    const focus: string[] = [];
    for (let i = 0; i < 12; i++) {
      await page.keyboard.press("Tab");
      focus.push(
        await page.evaluate(() => {
          const el = document.activeElement as HTMLElement | null;
          if (!el) return "(none)";
          const cs = getComputedStyle(el);
          return `${el.tagName}:${(el.textContent ?? el.getAttribute("aria-label") ?? "").trim().slice(0, 20)} outline=${cs.outlineStyle}/${cs.outlineWidth} shadow=${cs.boxShadow !== "none"}`;
        }),
      );
      if (i === 0) await shot(page, "kbd-01-first-tab");
    }
    notes.push({ name: "keyboard-tab-order", focus });
    await shot(page, "kbd-02-after-12-tabs");
  });

  // 通信障害：オフラインで検索
  await withContext(browser, VIEWS.desktop, async (ctx, page) => {
    await login(page);
    await page.goto(`${BASE}/courses/${largeCourse}`);
    await ctx.setOffline(true);
    const link = page.getByRole("link", { name: /レビューを投稿|投稿する/ }).first();
    if (await link.count()) await link.click().catch(() => undefined);
    await page.waitForTimeout(1500);
    await shot(page, "net-01-offline-navigation");
    await ctx.setOffline(false);
  });

  // 認証期限切れ：Cookie を消して保護ページへ
  await withContext(browser, VIEWS.desktop, async (ctx, page) => {
    await login(page);
    await ctx.clearCookies();
    await page.goto(`${BASE}/courses/${largeCourse}`);
    await shot(page, "auth-01-expired-course");
    await page.goto(`${BASE}/search`);
    await shot(page, "auth-02-expired-search");
  });

  await browser.close();
  writeFileSync(`${outDir}/notes.json`, JSON.stringify(notes, null, 2));
  console.log(`screenshots: ${outDir} (${notes.length} notes)`);
}

void main();
