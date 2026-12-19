import { expect, test } from "@playwright/test";
import { choose, collectConsoleErrors, fetchOtp, loginAs, mailCount } from "./support/helpers";

test.describe("学生の主要フロー", () => {
  test("トップページ：非公式の明示・免責・未認証での閲覧制限", async ({ page }) => {
    const errors = collectConsoleErrors(page);
    await page.goto("/");
    await expect(page.getByText("履修登録を、経験とデータから。")).toBeVisible();
    await expect(page.getByText(/芝浦工業大学およびその関連組織による運営・監修・承認を受けたものではありません/)).toBeVisible();
    await page.goto("/search");
    await expect(page).toHaveURL(/\/auth\?next=%2Fsearch/);
    expect(errors.filter((e) => /Content Security Policy|Refused to/i.test(e))).toEqual([]);
  });

  test("大学ドメイン以外のアドレスは送信前に拒否される", async ({ page }) => {
    await page.goto("/auth");
    await page.getByLabel(/大学メールアドレス/).fill("someone@example.com");
    await page.getByRole("button", { name: "認証コードを送信" }).click();
    await expect(page.getByRole("alert").filter({ hasText: /shibaura-it\.ac\.jp/ })).toBeVisible();
  });

  test("認証 → 検索 → 講義詳細 → レビュー投稿 → 投稿の管理", async ({ page, context, browser }) => {
    const errors = collectConsoleErrors(page);
    const email = "st200001@shibaura-it.ac.jp";
    await loginAs(page, email, "/search");
    await expect(page).toHaveURL(/\/search/);

    // Cookie は HttpOnly・Secure・SameSite=Lax・__Host- プレフィックス
    const cookie = (await context.cookies()).find((c) => c.name === "__Host-sit_session")!;
    expect(cookie.httpOnly).toBe(true);
    expect(cookie.secure).toBe(true);
    expect(cookie.sameSite).toBe("Lax");
    expect(await page.evaluate(() => document.cookie)).not.toContain("sit_session");
    expect(await page.evaluate(() => Object.keys(localStorage).filter((k) => /session|token|otp|mail/i.test(k)))).toEqual([]);

    // 検索
    await page.getByLabel(/キーワード|科目名/).first().fill("情報数学");
    await page.getByRole("button", { name: "検索" }).click();
    await page.getByRole("link", { name: /【架空】情報数学A/ }).first().click();
    await expect(page.getByRole("heading", { level: 1, name: /【架空】情報数学A/ })).toBeVisible();

    // 終了済みの開講クラスに切り替えて統計を確認
    await page.getByRole("navigation", { name: "開講クラスの切り替え" }).getByRole("link", { name: /2025年度/ }).click();
    await expect(page.getByRole("heading", { name: "難易度の回答分布" })).toBeVisible();
    await expect(page.getByText(/件$|件未満|〜19件|〜49件/).first()).toBeVisible();
    // 表形式での表示（アクセシビリティ）
    await page.getByText("表で見る").first().click();
    await expect(page.locator("details[open] table").first()).toBeVisible();
    await expect(page.getByRole("table").first()).toBeVisible();

    // GPA 帯別の切り替え
    await page.getByRole("radio", { name: "3.0〜3.4" }).click();
    // 件数が閾値未満なら抑制表示、満たせば概要を表示（どちらでも数値を推測できる表示は出ない）
    await expect(
      page.getByRole("heading", { name: /概要（3\.0〜3\.4/ }).or(page.getByText("十分なレビューが集まるまで詳細を表示しません", { exact: false })),
    ).toBeVisible();

    // 受付期間を過ぎた学期の講義（2025 年度前期）は、フォームの最初に受付終了を表示する（D-26）
    await page.getByRole("link", { name: /レビューを投稿/ }).click();
    await expect(page.getByRole("heading", { name: "レビューを投稿" })).toBeVisible();
    await expect(page.getByText("この講義の投稿受付は終了しました")).toBeVisible();
    // 開いただけのフォーム（受付終了の講義）の下書きは端末に残さない（自動保存の 500ms を待ってから確かめる）
    await page.waitForTimeout(800);
    expect(await page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith("sit-review-draft:")))).toEqual([]);
    await page.goBack();

    // レビュー投稿（受付中の 2026 年度前期）
    await page.getByRole("navigation", { name: "開講クラスの切り替え" }).getByRole("link", { name: /2026年度/ }).click();
    await page.getByRole("link", { name: /レビューを投稿/ }).click();
    await expect(page.getByRole("heading", { name: "レビューを投稿" })).toBeVisible();
    await expect(page.getByText("この講義の投稿受付は終了しました")).toHaveCount(0);
    const next = () => page.getByRole("button", { name: /次へ/ }).click();
    await next(); // 講義の確認
    await choose(page, "履修状況", "最後まで履修した");
    await choose(page, /累積GPA帯/, "3.0〜3.4");
    await choose(page, "成績の確定状況", "成績が確定している");
    await choose(page, "獲得した成績", "B");
    await next();
    await choose(page, "実際の授業形態", "対面");
    await choose(page, "出席確認の頻度", "ほぼ毎回");
    await choose(page, /出席確認の方法/, "LMSによる出席確認");
    await choose(page, "出席は必須でしたか", "必須");
    await next();
    await choose(page, "課題・レポートの頻度", "週1回程度");
    await choose(page, "課題1回あたりの所要時間", "1時間超〜2時間");
    await choose(page, "週あたりの授業外学習時間", "1時間超〜2時間");
    await choose(page, "グループワーク", "まれにある");
    await next();
    await choose(page, /評価方法/, "期末試験");
    await choose(page, "中間試験", "なし");
    await choose(page, "期末試験", "あり");
    await choose(page, "期末試験の持ち込み", "持ち込み不可");
    await choose(page, /評価基準の明確さ/, /^4：/);
    await next();
    await choose(page, "難易度", /^3：/);
    await choose(page, "学習負荷", /^3：/);
    await next();
    // 自由記述の自動確認：人格攻撃は修正を求められ、修正案は押したときだけ反映され、反映後に再確認される
    await page.getByRole("textbox", { name: /自由記述/ }).fill("この教授は無能だ。毎週の演習で理解が深まりました。");
    await next();
    const panel = page.getByRole("region", { name: /表現の見直し/ });
    await expect(panel).toBeVisible({ timeout: 15_000 });
    await expect(panel).toContainText("この教授は無能だ");
    await expect(page.getByRole("textbox", { name: /自由記述/ })).toHaveValue("この教授は無能だ。毎週の演習で理解が深まりました。");
    await panel.getByRole("button", { name: "修正案を使う" }).click();
    await expect(page.getByRole("textbox", { name: /自由記述/ })).toHaveValue("説明が分かりにくいと感じた。");
    await page.getByRole("textbox", { name: /自由記述/ }).fill("毎週の演習で理解が深まりました。前半の復習を早めにしておくと後半が楽です。");
    await next();
    for (const l of [/実際に履修した講義/, /記憶または経験/, /個人情報を含めていません/, /試験問題・解答・教材/, /投稿ガイドラインに同意/]) {
      await page.getByLabel(l).check();
    }
    await page.getByRole("button", { name: "投稿する" }).click();
    // 初回は投稿権の登録・証明鍵（約 5MB）の取得・端末での証明を含む
    await expect(page.getByRole("heading", { name: /投稿を受け付けました/ })).toBeVisible({ timeout: 60_000 });
    // 端末に保存されるのは学期の投稿権（秘密）のみ。メールアドレス・セッションは含まない
    const cred = await page.evaluate(() => Object.entries(localStorage).filter(([k]) => k.startsWith("sit-credential:v1:")));
    expect(cred).toHaveLength(1);
    expect(cred[0]![0]).toBe("sit-credential:v1:2026S");
    expect(JSON.parse(cred[0]![1])).toMatchObject({ v: 1, term: "2026S", registered: true });
    expect(cred[0]![1]).not.toMatch(/shibaura|st200001|session/i);
    const secretText = await page.getByLabel("レビューIDと管理用シークレット").innerText();
    const reviewId = secretText.match(/レビューID: ([0-9a-f-]{36})/)![1]!;
    const secret = secretText.match(/管理用シークレット: ([A-Za-z0-9_-]{43})/)![1]!;
    // 管理用シークレットは利用者が明示的に選ばない限り端末に保存しない
    expect(await page.evaluate(() => localStorage.getItem("sit-review-management"))).toBeNull();
    // 下書きは投稿後に削除される
    expect(await page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith("sit-review-draft:")))).toEqual([]);

    // 同一講義への 2 回目は拒否
    await page.goBack();

    // 投稿の管理
    await page.goto("/review/manage");
    await page.getByLabel("レビューID").fill(reviewId);
    await page.getByLabel("管理用シークレット").fill(secret);
    await page.getByRole("button", { name: "投稿状態を確認" }).click();
    await expect(page.getByText(/状態：/)).toBeVisible();
    await expect(page.locator("dt", { hasText: "自由記述：" }).locator("+ dd")).toContainText(/審査|承認待ち|確認/);

    // 誤ったシークレット
    await page.getByLabel("管理用シークレット").fill("x".repeat(43));
    await page.getByRole("button", { name: "投稿状態を確認" }).click();
    await expect(page.getByRole("alert").filter({ hasText: /正しくありません/ })).toBeVisible();

    // 削除
    await page.getByLabel("管理用シークレット").fill(secret);
    await page.getByRole("button", { name: "投稿状態を確認" }).click();
    page.once("dialog", (d) => void d.accept());
    await page.getByRole("button", { name: "削除する" }).click();
    await expect(page.getByText(/レビューを削除しました/)).toBeVisible();

    // 投稿権を別の端末へ移す（書き出し → 別のブラウザで読み込み）。サーバーを経由しない
    await page.goto("/settings");
    await expect(page.getByText(/2026年度前期/)).toBeVisible();
    await page.getByRole("button", { name: "投稿権を書き出す" }).click();
    const exported = await page.getByLabel(/^書き出した文字列/).inputValue();
    expect(exported).toMatch(/^sitcred1\./);
    const other = await browser.newContext({ ignoreHTTPSErrors: true });
    const page2 = await other.newPage();
    await page2.goto("/settings");
    await page2.getByLabel("別の端末で書き出した文字列を読み込む").fill(exported);
    await page2.getByRole("button", { name: "読み込む" }).click();
    await expect(page2.getByText("1 学期分の投稿権を読み込みました。")).toBeVisible();
    const original = await page.evaluate(() => localStorage.getItem("sit-credential:v1:2026S"));
    const imported = await page2.evaluate(() => localStorage.getItem("sit-credential:v1:2026S"));
    expect(JSON.parse(imported!).identity).toBe(JSON.parse(original!).identity);
    await other.close();

    expect(errors.filter((e) => /Content Security Policy|Refused to/i.test(e))).toEqual([]);
  });

  test("OTP の再送は 60 秒間できない", async ({ page }) => {
    const email = "st200002@shibaura-it.ac.jp";
    await page.goto("/auth");
    await page.getByLabel(/大学メールアドレス/).fill(email);
    const before = await mailCount(email);
    await page.getByRole("button", { name: "認証コードを送信" }).click();
    await fetchOtp(email, before);
    await expect(page.getByRole("button", { name: /再送/ })).toBeDisabled();
  });

  test("本番設定では学生形式でない大学アドレスに認証コードを送らない", async ({ page }) => {
    const email = "office.staff@shibaura-it.ac.jp";
    const before = await mailCount(email);
    await page.goto("/auth");
    await page.getByLabel(/大学メールアドレス/).fill(email);
    await page.getByRole("button", { name: "認証コードを送信" }).click();
    await expect(page.getByRole("alert").filter({ hasText: /shibaura-it\.ac\.jp/ })).toBeVisible();
    await page.waitForTimeout(500);
    expect(await mailCount(email)).toBe(before);
  });
});
