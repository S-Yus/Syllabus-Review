/**
 * 参考：RSA の秘密鍵演算（RFC 9474 の RSASP1 と同じ m^d mod n）を OpenSSL で行った場合の速度。
 * blindrsa-ts は Node.js では純 JavaScript の多倍長演算で署名するため遅い。本番の発行者は
 * ネイティブ実装（OpenSSL・HSM）で RSASP1 を行う想定のため、その目安を測る。
 */
import { generateKeyPairSync, privateDecrypt, constants, randomBytes } from "node:crypto";
const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const N = 2000;
const inputs = Array.from({ length: N }, () => { const b = randomBytes(256); b[0] &= 0x3f; return b; });
const t = performance.now();
for (const x of inputs) privateDecrypt({ key: privateKey, padding: constants.RSA_NO_PADDING }, x);
const ms = performance.now() - t;
console.log(JSON.stringify({ op: "RSASP1 (OpenSSL, 2048-bit, CRT)", count: N, totalMs: Math.round(ms), msPerOp: +(ms / N).toFixed(3) }));
