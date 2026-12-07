/**
 * 匿名投稿券 PoC の計測（Node.js。ブラウザ・スマートフォンでの実測ではない）。
 *   node bench.mjs [件数...]  → 結果を JSON で標準出力
 */
import { Issuer, Client } from "./lib.mjs";
import { cpus } from "node:os";

const sizes = process.argv.slice(2).map(Number).filter(Boolean);
const results = [];
for (const N of sizes.length ? sizes : [50, 200, 1000]) {
  const ids = Array.from({ length: N }, (_, i) => `off-${i}`);
  let t = performance.now();
  const issuer = await new Issuer({ termId: "2027S", offeringIds: ids }).init();
  const keygenMs = performance.now() - t;
  const dir = await issuer.publicKeyDirectory();
  const c = new Client(dir);
  t = performance.now();
  const reqs = await c.buildRequests();
  const clientBlindMs = performance.now() - t;
  t = performance.now();
  const res = await issuer.issue("st000001@example.test", reqs);
  const serverSignMs = performance.now() - t;
  t = performance.now();
  await c.finalize(res);
  const clientFinalizeMs = performance.now() - t;
  const bytesUp = reqs.reduce((s, r) => s + r.blindedMsg.length, 0);
  const bytesDown = res.reduce((s, r) => s + r.blindSig.length, 0);
  const stored = [...c.tokens.values()].reduce((s, x) => s + x.msg.length + x.sig.length, 0);
  results.push({
    offerings: N,
    keygenMs: Math.round(keygenMs),
    clientBlindMs: Math.round(clientBlindMs),
    serverSignMs: Math.round(serverSignMs),
    serverSignMsPerToken: +(serverSignMs / N).toFixed(2),
    clientFinalizeMs: Math.round(clientFinalizeMs),
    requestBytes: bytesUp,
    responseBytes: bytesDown,
    storedTokenBytes: stored,
    publicKeyDirectoryBytes: N * 294,
  });
}
console.log(JSON.stringify({ env: { node: process.version, cpu: cpus()[0]?.model, vcpu: cpus().length }, results }, null, 2));
