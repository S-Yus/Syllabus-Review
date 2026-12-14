/**
 * E2E 用の推論サーバーのスタブ（OpenAI 互換 /v1/chat/completions）。ループバックでのみ待ち受ける。
 * 本番ビルドではモック判定器を使えないため、HTTP の境界でスタブする。本文は記録しない。
 */
import { createServer } from "node:http";
import { LLM_STUB_PORT, e2eEnv } from "./env";

const key = e2eEnv().MODERATION_LLM_API_KEY;

function judge(text: string) {
  const empty = { violations: [], categories: [], severity: "NONE", decision: "ALLOW", human_review_required: false, suggested_revision: null };
  if (text.includes("無能")) {
    const quote = text.match(/[^。]*無能[^。]*/)?.[0] ?? "無能";
    return {
      violations: [{ category: "PERSONAL_ATTACK", quote, reason: "教員の能力を貶める表現です。" }],
      categories: ["PERSONAL_ATTACK"],
      severity: "MEDIUM",
      decision: "REQUEST_REVISION",
      human_review_required: false,
      suggested_revision: "説明が分かりにくいと感じた。",
    };
  }
  return empty;
}

createServer((req, res) => {
  if (req.url === "/health") return void res.end("ok");
  if (req.headers.authorization !== `Bearer ${key}`) return void res.writeHead(401).end();
  if (req.method === "GET" && req.url === "/v1/models") return void res.writeHead(200, { "content-type": "application/json" }).end('{"data":[]}');
  if (req.method !== "POST" || req.url !== "/v1/chat/completions") return void res.writeHead(404).end();
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    const msg = (JSON.parse(body) as { messages: { role: string; content: string }[] }).messages.find((m) => m.role === "user")!.content;
    const text = (JSON.parse(msg.slice(msg.indexOf("{"), msg.lastIndexOf("}") + 1)) as { review_text: string }).review_text;
    res
      .writeHead(200, { "content-type": "application/json" })
      .end(JSON.stringify({ choices: [{ message: { role: "assistant", content: JSON.stringify(judge(text)) }, finish_reason: "stop" }] }));
  });
}).listen(LLM_STUB_PORT, "127.0.0.1");
