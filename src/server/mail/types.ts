export interface OutgoingMail {
  to: string;
  subject: string;
  text: string;
}

/** メール送信事業者を差し替え可能にするためのインターフェース */
export interface MailProvider {
  readonly name: string;
  send(mail: OutgoingMail): Promise<void>;
}
