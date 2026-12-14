/**
 * 匿名投稿券 PoC の検証（node --test）。本番の認証方式は変更しない。
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { webcrypto } from "node:crypto";
import { Issuer, ReviewServer, obtainTokens, hex } from "./lib.mjs";

const OFFERINGS = ["off-A", "off-B", "off-C"];
const EMAIL = "st000001@example.test"; // 架空

async function setup(opts = {}) {
  const issuer = await new Issuer({ termId: "2027S", offeringIds: OFFERINGS, ...opts }).init();
  const dir = await issuer.publicKeyDirectory();
  return { issuer, dir, server: new ReviewServer(dir) };
}

test("券があれば各開講クラスに 1 件ずつ投稿できる", async () => {
  const { issuer, dir, server } = await setup();
  const c = await obtainTokens(issuer, dir, EMAIL);
  await server.submit("off-A", c.tokens.get("off-A"), { difficulty: 3 });
  await server.submit("off-B", c.tokens.get("off-B"), { difficulty: 4 });
  assert.equal(server.reviews.length, 2);
});

test("同じ券の再使用は拒否される（使い捨て券の二重使用防止）", async () => {
  const { issuer, dir, server } = await setup();
  const c = await obtainTokens(issuer, dir, EMAIL);
  await server.submit("off-A", c.tokens.get("off-A"), { difficulty: 3 });
  await assert.rejects(server.submit("off-A", c.tokens.get("off-A"), { difficulty: 5 }), /DUPLICATE_REVIEW/);
});

test("再認証・別端末・新しい端末内秘密では券を再取得できない（重複発行の防止）", async () => {
  const { issuer, dir } = await setup();
  await obtainTokens(issuer, dir, EMAIL);
  // 新しい Client は新しい乱数（端末内の秘密）を生成するが、発行記録で拒否される
  await assert.rejects(obtainTokens(issuer, dir, EMAIL), /ALREADY_ISSUED/);
  // 大文字・空白の違いでも同じアドレスとして扱う
  await assert.rejects(obtainTokens(issuer, dir, ` ${EMAIL.toUpperCase()} `), /ALREADY_ISSUED/);
});

test("比較：重複発行の記録がなければ、使い捨て券でも同じ講義に 2 件投稿できる", async () => {
  const { issuer, dir, server } = await setup({ dedupe: false });
  const c1 = await obtainTokens(issuer, dir, EMAIL);
  const c2 = await obtainTokens(issuer, dir, EMAIL); // 再認証で 2 組目
  await server.submit("off-A", c1.tokens.get("off-A"), { difficulty: 5 });
  await server.submit("off-A", c2.tokens.get("off-A"), { difficulty: 5 });
  assert.equal(server.reviews.length, 2, "使い捨て（二重使用防止）だけでは 1 人 1 件にならない");
});

test("別の開講クラスの券・別の学期の券は使えない（鍵と券本文で対象を固定）", async () => {
  const { issuer, dir, server } = await setup();
  const c = await obtainTokens(issuer, dir, EMAIL);
  await assert.rejects(server.submit("off-B", c.tokens.get("off-A"), {}), /TOKEN_SCOPE_MISMATCH/);
  const next = await new Issuer({ termId: "2027F", offeringIds: OFFERINGS }).init();
  const nextServer = new ReviewServer(await next.publicKeyDirectory());
  await assert.rejects(nextServer.submit("off-A", c.tokens.get("off-A"), {}), /TOKEN_SCOPE_MISMATCH/);
});

test("一部の開講クラスだけの要求は拒否される（履修予定を発行者に明かさない）", async () => {
  const { issuer, dir } = await setup();
  const { Client } = await import("./lib.mjs");
  const c = new Client(dir);
  const reqs = (await c.buildRequests()).filter((r) => r.offeringId !== "off-C");
  await assert.rejects(issuer.issue(EMAIL, reqs), /ALL_OFFERINGS_REQUIRED/);
});

test("改ざん・偽造した券は拒否される", async () => {
  const { issuer, dir, server } = await setup();
  const c = await obtainTokens(issuer, dir, EMAIL);
  const t = c.tokens.get("off-A");
  const forged = { msg: t.msg, sig: Uint8Array.from(t.sig, (b, i) => (i === 10 ? b ^ 1 : b)) };
  await assert.rejects(server.submit("off-A", forged, {}), /INVALID_TOKEN/);
});

test("発行者の記録と投稿側の記録に共通の値がなく、発行者は秘密鍵を使っても対応付けを絞り込めない", async () => {
  const { issuer, dir, server } = await setup();
  const emails = Array.from({ length: 5 }, (_, i) => `st00000${i}@example.test`);
  const clients = [];
  for (const e of emails) clients.push(await obtainTokens(issuer, dir, e));
  // 投稿順を入れ替える（実運用では投稿時刻も発行時刻と無関係になる）
  for (const c of [...clients].reverse()) await server.submit("off-A", c.tokens.get("off-A"), {});

  // 1) バイト列として共通部分がない
  const issuerView = new Set(issuer.transcript.flatMap((t) => [t.blindedMsg, t.blindSig]));
  for (const c of clients) {
    const t = c.tokens.get("off-A");
    assert.ok(!issuerView.has(hex(t.msg)) && !issuerView.has(hex(t.sig)));
  }

  // 2) 秘密鍵 d を持つ発行者でも、どの「発行時のブラインド値」とどの「使用された券」の組も整合してしまう
  //    （r = (blinded × m^-1)^d mod n が常に存在する＝RSA ブラインド署名のブラインド性）
  const jwk = await webcrypto.subtle.exportKey("jwk", issuer.keys.get("off-A").privateKey);
  const b = (s) => BigInt("0x" + Buffer.from(s, "base64url").toString("hex"));
  const n = b(jwk.n), d = b(jwk.d), e = b(jwk.e);
  const modpow = (x, k, m) => {
    let r = 1n;
    x %= m;
    while (k > 0n) {
      if (k & 1n) r = (r * x) % m;
      x = (x * x) % m;
      k >>= 1n;
    }
    return r;
  };
  const inv = (a, m) => egcdInv(a, m);
  function egcdInv(a, m) {
    let [r0, r1, s0, s1] = [a % m, m, 1n, 0n];
    while (r1 !== 0n) {
      const q = r0 / r1;
      [r0, r1] = [r1, r0 - q * r1];
      [s0, s1] = [s1, s0 - q * s1];
    }
    return ((s0 % m) + m) % m;
  }
  const blinded = issuer.transcript.filter((t) => t.offeringId === "off-A").map((t) => BigInt("0x" + t.blindedMsg));
  const encoded = clients.map((c) => modpow(BigInt("0x" + hex(c.tokens.get("off-A").sig)), e, n)); // m_i = s_i^e
  let consistent = 0;
  for (const m of encoded)
    for (const bl of blinded) {
      const r = modpow((bl * inv(m, n)) % n, d, n);
      if ((modpow(r, e, n) * m) % n === bl) consistent++;
    }
  assert.equal(consistent, encoded.length * blinded.length, "全ての組が整合する＝発行記録から投稿者を絞り込めない");
});
