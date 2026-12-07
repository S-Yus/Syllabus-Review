/**
 * E2E 専用のローカル SMTP シンク（127.0.0.1 のみで待ち受け、外部へ送信しない）。
 * 受信したメールはメモリ上にのみ保持し、テストは HTTP で最新メールを取得する。
 */
import { createServer } from "node:http";
import { SMTPServer } from "smtp-server";
import { SINK_HTTP_PORT, SINK_SMTP_PORT } from "./env";

const inbox = new Map<string, string[]>();

const smtp = new SMTPServer({
  authOptional: true,
  disabledCommands: ["STARTTLS"],
  onData(stream, session, cb) {
    let data = "";
    stream.on("data", (c: Buffer) => (data += c.toString("utf8")));
    stream.on("end", () => {
      for (const rcpt of session.envelope.rcptTo) {
        const list = inbox.get(rcpt.address.toLowerCase()) ?? [];
        list.push(data);
        inbox.set(rcpt.address.toLowerCase(), list);
      }
      cb();
    });
  },
});
smtp.listen(SINK_SMTP_PORT, "127.0.0.1");

createServer((req, res) => {
  const url = new URL(req.url ?? "/", "http://127.0.0.1");
  if (url.pathname === "/health") return void res.end("ok");
  const to = (url.searchParams.get("to") ?? "").toLowerCase();
  const msgs = inbox.get(to) ?? [];
  res.setHeader("content-type", "application/json");
  res.end(JSON.stringify({ count: msgs.length, latest: msgs.at(-1) ?? null }));
}).listen(SINK_HTTP_PORT, "127.0.0.1");
