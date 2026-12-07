/**
 * Semaphore v4（方式 C）の計測：スコープ（開講クラス）ごとの nullifier と、新しい秘密による再登録の挙動。
 * 証明鍵は npm の @zk-kit/semaphore-artifacts（PSE 配布物と同じもの）をローカルから読む。
 * Node.js での計測でありブラウザ・スマートフォンの実測ではない。
 */
import { statSync } from "node:fs";
import { cpus } from "node:os";
import { Identity, Group, generateProof, verifyProof } from "@semaphore-protocol/core";

const art = (d) => ({
  wasm: `node_modules/@zk-kit/semaphore-artifacts/semaphore-${d}.wasm`,
  zkey: `node_modules/@zk-kit/semaphore-artifacts/semaphore-${d}.zkey`,
});
const out = { env: { node: process.version, cpu: cpus()[0]?.model, vcpu: cpus().length }, depths: [] };
const members = Array.from({ length: 200 }, () => new Identity());
const group = new Group(members.map((m) => m.commitment));
const alice = members[7];
for (const depth of [8, 16, 20]) {
  const a = art(depth);
  const r = { depth, maxMembers: 2 ** depth, zkeyBytes: statSync(a.zkey).size, wasmBytes: statSync(a.wasm).size };
  let t = performance.now();
  const p1 = await generateProof(alice, group, "review-hash-1", "offering-A", depth, a);
  r.firstProofMs = Math.round(performance.now() - t);
  const times = [];
  for (let i = 0; i < 3; i++) {
    t = performance.now();
    await generateProof(alice, group, `review-hash-x${i}`, "offering-A", depth, a);
    times.push(performance.now() - t);
  }
  r.proofMsMedian = Math.round(times.sort((x, y) => x - y)[1]);
  t = performance.now();
  r.verifyOk = await verifyProof(p1);
  r.verifyMs = Math.round(performance.now() - t);
  r.proofJsonBytes = JSON.stringify(p1).length;
  out.depths.push(r);
}
const p1 = await generateProof(alice, group, "m1", "offering-A", 8, art(8));
const p2 = await generateProof(alice, group, "m2", "offering-A", 8, art(8));
const p3 = await generateProof(alice, group, "m3", "offering-B", 8, art(8));
out.sameScopeSameNullifier = p1.nullifier === p2.nullifier;
out.differentScopeDifferentNullifier = p1.nullifier !== p3.nullifier;
const alice2 = new Identity(); // 同じ人が端末で新しい秘密を作り、発行記録なしで再登録した場合
group.addMember(alice2.commitment);
const p4 = await generateProof(alice2, group, "m4", "offering-A", 8, art(8));
out.reRegisteredIdentityGetsNewNullifier = p4.nullifier !== p1.nullifier;
console.log(JSON.stringify(out, null, 2));
process.exit(0);
