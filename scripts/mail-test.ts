/**
 * 送信メールの疎通確認（運営者専用）。認証コードを含まない試験メールを 1 通だけ送る。
 * 学生用アドレスの形式が未確認の間は、本番の認証メールは送られない（STUDENT_ONLY）ため、
 * 送達・迷惑メール判定・SPF/DKIM/DMARC の確認にはこれを使う（docs/DEPLOY_SIT.md §5）。
 *
 * 使い方（宛先は運営者自身のアドレス。送信には運営者の明示的な実行が必要）:
 *   node --import tsx scripts/mail-test.ts <宛先> --send
 *
 * - 宛先・本文・送信サービスの応答はログにも画面にも出さない（結果の成否と誤りの種類のみ）
 * - --send がなければ設定の確認だけをして送らない
 */
import "./_env";
import { getEnv } from "@/lib/config/env";
import { getMailProvider, SERVICE_NAME } from "@/server/mail";

async function main() {
  const [to, flag] = process.argv.slice(2);
  if (!to || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) {
    console.error("使い方: node --import tsx scripts/mail-test.ts <宛先> --send");
    process.exitCode = 2;
    return;
  }
  const env = getEnv();
  const auth = env.MAIL_PROVIDER === "smtp" ? (env.SMTP_USER ? "あり" : "なし") : "API キー";
  console.log(`送信方式: ${env.MAIL_PROVIDER}／送信元: ${env.MAIL_FROM_ADDRESS}／認証: ${auth}`);
  if (flag !== "--send") {
    console.log("--send を付けると試験メールを 1 通送ります（設定の確認のみで終了）。");
    return;
  }
  try {
    await getMailProvider().send({
      to,
      subject: `${SERVICE_NAME}（非公式） 送信試験`,
      text: [
        `${SERVICE_NAME}の運営者による送信試験のメールです。認証コードは含みません。`,
        "受信箱に届いたか（迷惑メールに入っていないか）、ヘッダの SPF・DKIM・DMARC が pass かを確認してください。",
      ].join("\n"),
    });
    console.log("送信しました。受信箱とメールヘッダ（Authentication-Results）を確認してください。");
  } catch (e) {
    const err = e as { code?: string; responseCode?: number; name?: string };
    console.error(
      `送信できませんでした: ${err.code ?? err.name ?? "Error"}${err.responseCode ? ` (${err.responseCode})` : ""}`,
    );
    process.exitCode = 1;
  }
}

void main().then(() => process.exit());
