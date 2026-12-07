import { expect, type Page } from "@playwright/test";
import { SINK_HTTP_PORT } from "./env";

/** ローカル SMTP シンクから最新の OTP を取得する（quoted-printable / base64 両対応） */
export async function fetchOtp(email: string, previousCount = 0): Promise<string> {
  for (let i = 0; i < 50; i++) {
    const r = await fetch(`http://127.0.0.1:${SINK_HTTP_PORT}/latest?to=${encodeURIComponent(email)}`);
    const j = (await r.json()) as { count: number; latest: string | null };
    if (j.latest && j.count > previousCount) {
      const raw = j.latest.replace(/=\r?\n/g, "");
      const direct = raw.match(/認証コード: (\d{8})/)?.[1];
      if (direct) return direct;
      const body = raw.split(/\r?\n\r?\n/).slice(1).join("\n");
      const decoded = Buffer.from(body.replace(/[^A-Za-z0-9+/=]/g, ""), "base64").toString("utf8");
      const code = decoded.match(/\b(\d{8})\b/)?.[1];
      if (code) return code;
    }
    await new Promise((res) => setTimeout(res, 200));
  }
  throw new Error("OTP mail not received");
}

export async function mailCount(email: string): Promise<number> {
  const r = await fetch(`http://127.0.0.1:${SINK_HTTP_PORT}/latest?to=${encodeURIComponent(email)}`);
  return ((await r.json()) as { count: number }).count;
}

export async function loginAs(page: Page, email: string, next = "/") {
  await page.goto(`/auth?next=${encodeURIComponent(next)}`);
  await page.getByLabel(/大学メールアドレス/).fill(email);
  const before = await mailCount(email);
  await page.getByRole("button", { name: /コードを送信|認証コードを送信/ }).click();
  const otp = await fetchOtp(email, before);
  await page.getByLabel(/認証コード/).fill(otp);
  await page.getByRole("button", { name: /^認証する|確認/ }).click();
  await expect(page.getByRole("button", { name: "ログアウト" })).toBeVisible();
}

/** fieldset（legend）単位でラジオ・チェックを選ぶ */
export async function choose(page: Page, legend: string | RegExp, label: string | RegExp) {
  await page.getByRole("group", { name: legend }).getByLabel(label, { exact: typeof label === "string" }).check();
}

/** CSP 違反やスクリプトエラーを収集する */
export function collectConsoleErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  page.on("pageerror", (e) => errors.push(e.message));
  return errors;
}
