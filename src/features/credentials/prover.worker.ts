/// <reference lib="webworker" />
/**
 * 匿名の投稿権の証明を生成する Web Worker（Semaphore v4）。画面の操作を止めないよう別スレッドで動かす。
 * - 証明鍵は同一オリジン（/zk）から取得し、SHA-256 を固定値（config/anon-credentials.json）と照合してから使う。
 * - 端末の秘密はこの Worker とブラウザの localStorage の中だけにあり、サーバーには送らない。
 */
import config from "@config/anon-credentials.json";
import { Group } from "@semaphore-protocol/group";
import { Identity } from "@semaphore-protocol/identity";
import { generateProof } from "@semaphore-protocol/proof";

export interface ProveRequest {
  id: number;
  identity: string;
  members: string[];
  message: string;
  scope: string;
  depth: number;
}
export type ProveResponse =
  | { id: number; ok: true; proof: { merkleTreeDepth: number; merkleTreeRoot: string; nullifier: string; message: string; scope: string; points: string[] } }
  | { id: number; ok: false; error: "NOT_A_MEMBER" | "ARTIFACT_INTEGRITY" | "PROOF_FAILED" };

let artifacts: Promise<{ wasm: Uint8Array; zkey: Uint8Array }> | null = null;

async function fetchVerified(path: string, sha256: string): Promise<Uint8Array> {
  const res = await fetch(path, { credentials: "omit" });
  if (!res.ok) throw new Error("ARTIFACT_INTEGRITY");
  const bytes = new Uint8Array(await res.arrayBuffer());
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  const hex = Array.from(digest, (b) => b.toString(16).padStart(2, "0")).join("");
  if (hex !== sha256) throw new Error("ARTIFACT_INTEGRITY");
  return bytes;
}

function loadArtifacts() {
  artifacts ??= Promise.all([
    fetchVerified(config.artifacts.wasmPath, config.artifacts.wasmSha256),
    fetchVerified(config.artifacts.zkeyPath, config.artifacts.zkeySha256),
  ]).then(([wasm, zkey]) => ({ wasm, zkey }));
  artifacts.catch(() => {
    artifacts = null;
  });
  return artifacts;
}

self.onmessage = async (e: MessageEvent<ProveRequest>) => {
  const req = e.data;
  try {
    const identity = Identity.import(req.identity);
    const group = new Group(req.members.map((m) => BigInt(m)));
    if (group.indexOf(identity.commitment) < 0) {
      self.postMessage({ id: req.id, ok: false, error: "NOT_A_MEMBER" } satisfies ProveResponse);
      return;
    }
    let a: { wasm: Uint8Array; zkey: Uint8Array };
    try {
      a = await loadArtifacts();
    } catch {
      self.postMessage({ id: req.id, ok: false, error: "ARTIFACT_INTEGRITY" } satisfies ProveResponse);
      return;
    }
    // snarkjs（fastfile）はバイト列をそのまま受け取れる。型定義は URL 文字列のみのため変換する
    const proof = await generateProof(identity, group, req.message, req.scope, req.depth, a as unknown as { wasm: string; zkey: string });
    self.postMessage({ id: req.id, ok: true, proof: { ...proof, points: proof.points.map(String) } } satisfies ProveResponse);
  } catch {
    self.postMessage({ id: req.id, ok: false, error: "PROOF_FAILED" } satisfies ProveResponse);
  }
};
