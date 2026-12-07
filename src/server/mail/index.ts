import { getEnv } from "@/lib/config/env";
import { ResendMailProvider, SmtpMailProvider } from "./providers";
import type { MailProvider } from "./types";

let provider: MailProvider | null = null;
let override: MailProvider | null = null;

export function getMailProvider(): MailProvider {
  if (override) return override;
  if (!provider) {
    const env = getEnv();
    provider = env.MAIL_PROVIDER === "resend" ? new ResendMailProvider(env) : new SmtpMailProvider(env);
  }
  return provider;
}

/** テスト専用。本番 (NODE_ENV=production) では使用不可 */
export function setMailProviderForTests(p: MailProvider | null): void {
  if (process.env.NODE_ENV === "production") throw new Error("not allowed in production");
  override = p;
}

export const SERVICE_NAME = "履修コンパス";

export function buildOtpMail(to: string, otp: string): { to: string; subject: string; text: string } {
  // 学籍番号・氏名・その他の利用者情報を本文に含めない
  return {
    to,
    subject: `${SERVICE_NAME}（非公式） 認証コード`,
    text: [
      `${SERVICE_NAME}（芝浦工業大学の学生有志による非公式サービス）の認証コードです。`,
      "",
      `認証コード: ${otp}`,
      "",
      "有効期限は5分です。このコードを他人に教えないでください。",
      "心当たりがない場合は、このメールを破棄してください。大学のパスワードを求めることはありません。",
      "",
      "本サービスは芝浦工業大学による運営・監修・承認を受けたものではありません。",
    ].join("\n"),
  };
}
