import nodemailer, { type Transporter } from "nodemailer";
import type { AppEnv } from "@/lib/config/env";
import type { MailProvider, OutgoingMail } from "./types";

/** SMTP（開発時は Mailpit）。送信ログは nodemailer 側でも無効化する */
export class SmtpMailProvider implements MailProvider {
  readonly name = "smtp";
  private transporter: Transporter;
  constructor(
    private readonly env: Pick<
      AppEnv,
      "SMTP_HOST" | "SMTP_PORT" | "SMTP_SECURE" | "SMTP_USER" | "SMTP_PASSWORD" | "MAIL_FROM_ADDRESS" | "MAIL_API_KEY"
    >,
  ) {
    const auth = env.SMTP_USER ? { user: env.SMTP_USER, pass: env.SMTP_PASSWORD } : undefined;
    this.transporter = nodemailer.createTransport({
      host: env.SMTP_HOST,
      port: env.SMTP_PORT,
      secure: env.SMTP_SECURE,
      // 認証情報を送る場合、暗号化されていない接続では送らない（587 番の STARTTLS を必須にする）
      requireTLS: auth !== undefined && !env.SMTP_SECURE,
      auth,
      logger: false,
      debug: false,
      connectionTimeout: 5000,
      greetingTimeout: 5000,
      socketTimeout: 10000,
    });
  }
  async send(mail: OutgoingMail): Promise<void> {
    await this.transporter.sendMail({
      from: this.env.MAIL_FROM_ADDRESS,
      to: mail.to,
      subject: mail.subject,
      text: mail.text,
      // トラッキング・追加ヘッダは付与しない
      disableFileAccess: true,
      disableUrlAccess: true,
    });
  }
}

/** Resend HTTP API（SDK を使わず最小限のフィールドのみ送信） */
export class ResendMailProvider implements MailProvider {
  readonly name = "resend";
  constructor(private readonly env: Pick<AppEnv, "MAIL_API_KEY" | "MAIL_FROM_ADDRESS">) {}
  async send(mail: OutgoingMail): Promise<void> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10000);
    try {
      const res = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${this.env.MAIL_API_KEY}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ from: this.env.MAIL_FROM_ADDRESS, to: [mail.to], subject: mail.subject, text: mail.text }),
        signal: controller.signal,
      });
      if (!res.ok) throw new Error(`mail provider responded ${res.status}`);
    } finally {
      clearTimeout(timer);
    }
  }
}
