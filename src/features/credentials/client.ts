"use client";

import { api, ApiError } from "@/lib/client/api";
import type { CredentialProofInput } from "./schema";
import type { ProveRequest, ProveResponse } from "./prover.worker";
import { CIRCUIT_DEPTH, messageOf, parseTerm, scopeOf } from "./terms";

/**
 * 匿名の投稿権（端末側。D-26）。
 * - 学期ごとの秘密（Semaphore の Identity）をこの端末の localStorage に保存する。サーバーには commitment だけを送る。
 * - 投稿時は、学期のグループの全構成員を取得し、Worker で「構成員であること」と開講クラス別の nullifier を証明する。
 * - 秘密を失うと、その学期は再発行（1 回まで）が必要になる。別の端末へは書き出し・読み込みで移す。
 * - ログアウトや下書きの削除では消さない（消すと再発行の枠を使ってしまうため）。設定画面から明示的に削除できる。
 */

const PREFIX = "sit-credential:v1:";
const EXPORT_PREFIX = "sitcred1.";

interface StoredCredential {
  v: 1;
  term: string;
  identity: string;
  registered: boolean;
}

function read(term: string): StoredCredential | null {
  try {
    const raw = localStorage.getItem(PREFIX + term);
    if (!raw) return null;
    const v = JSON.parse(raw) as StoredCredential;
    return v?.v === 1 && v.term === term && typeof v.identity === "string" ? v : null;
  } catch {
    return null;
  }
}

function write(c: StoredCredential) {
  localStorage.setItem(PREFIX + c.term, JSON.stringify(c));
}

export function listStoredTerms(): string[] {
  const out: string[] = [];
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k?.startsWith(PREFIX) && parseTerm(k.slice(PREFIX.length))) out.push(k.slice(PREFIX.length));
    }
  } catch {
    /* localStorage が使えない環境 */
  }
  return out.sort();
}

export function removeStoredTerm(term: string) {
  localStorage.removeItem(PREFIX + term);
}

/** 端末間の移行用の文字列（この端末の全学期の秘密を含む。他人に渡すと代わりに投稿されうる） */
export function exportCredentials(): string {
  const items = listStoredTerms()
    .map(read)
    .filter((c): c is StoredCredential => !!c && c.registered)
    .map((c) => ({ term: c.term, identity: c.identity }));
  const json = JSON.stringify(items);
  const b64 = btoa(String.fromCharCode(...new TextEncoder().encode(json)));
  return EXPORT_PREFIX + b64.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** 書き出した文字列を読み込む。読み込んだ学期の数を返す。形式が違えば例外 */
export async function importCredentials(text: string): Promise<number> {
  const t = text.trim();
  if (!t.startsWith(EXPORT_PREFIX)) throw new Error("FORMAT");
  const b64 = t.slice(EXPORT_PREFIX.length).replace(/-/g, "+").replace(/_/g, "/");
  const json = new TextDecoder().decode(Uint8Array.from(atob(b64 + "===".slice((b64.length + 3) % 4)), (ch) => ch.charCodeAt(0)));
  const items = JSON.parse(json) as { term: unknown; identity: unknown }[];
  if (!Array.isArray(items)) throw new Error("FORMAT");
  const { Identity } = await import("@semaphore-protocol/identity");
  let n = 0;
  for (const it of items) {
    if (typeof it.term !== "string" || !parseTerm(it.term) || typeof it.identity !== "string") throw new Error("FORMAT");
    Identity.import(it.identity); // 形式の検証（不正なら例外）
    write({ v: 1, term: it.term, identity: it.identity, registered: true });
    n++;
  }
  return n;
}

/** 学期の投稿権をこの端末で用意する（無ければ作って登録する。登録の再送は同じ commitment で行う） */
export async function ensureCredential(term: string): Promise<void> {
  const { Identity } = await import("@semaphore-protocol/identity");
  let stored = read(term);
  if (stored?.registered) return;
  if (!stored) {
    // 先に端末へ保存してから送る（応答が届かなくても、同じ秘密で再送すれば回数は増えない）
    stored = { v: 1, term, identity: new Identity().export(), registered: false };
    write(stored);
  }
  const identity = Identity.import(stored.identity);
  try {
    await api("/api/credentials/register", { method: "POST", body: { term, commitment: identity.commitment.toString() } });
  } catch (e) {
    if (e instanceof ApiError && (e.code === "ALREADY_ISSUED" || e.code === "TERM_CLOSED")) removeStoredTerm(term);
    throw e;
  }
  write({ ...stored, registered: true });
}

async function reRegister(term: string): Promise<void> {
  // グループに自分の commitment が無い（運営側の復旧などで失われた）場合、同じ秘密で登録し直す。nullifier は変わらない
  const stored = read(term);
  if (!stored) throw new Error("NO_CREDENTIAL");
  write({ ...stored, registered: false });
  await ensureCredential(term);
}

let worker: Worker | null = null;
let seq = 0;

function prove(req: Omit<ProveRequest, "id">): Promise<ProveResponse> {
  worker ??= new Worker(new URL("./prover.worker.ts", import.meta.url), { type: "module" });
  const w = worker;
  const id = ++seq;
  return new Promise((resolve, reject) => {
    const onMessage = (e: MessageEvent<ProveResponse>) => {
      if (e.data.id !== id) return;
      w.removeEventListener("message", onMessage);
      w.removeEventListener("error", onError);
      resolve(e.data);
    };
    const onError = () => {
      w.removeEventListener("message", onMessage);
      w.removeEventListener("error", onError);
      worker?.terminate();
      worker = null;
      reject(new Error("WORKER_FAILED"));
    };
    w.addEventListener("message", onMessage);
    w.addEventListener("error", onError);
    w.postMessage({ ...req, id } satisfies ProveRequest);
  });
}

export class CredentialError extends Error {
  constructor(public readonly code: "NOT_A_MEMBER" | "ARTIFACT_INTEGRITY" | "PROOF_FAILED" | "WORKER_FAILED") {
    super(code);
  }
}

/** 投稿用の証明を作る（初回は登録と証明鍵の取得を含む） */
export async function proveReview(term: string, offeringId: string, formId: string): Promise<CredentialProofInput> {
  await ensureCredential(term);
  for (let attempt = 0; attempt < 2; attempt++) {
    const group = await api<{ members: string[]; depth: number }>(`/api/credentials/groups/${encodeURIComponent(term)}`);
    if (group.depth !== CIRCUIT_DEPTH) throw new CredentialError("PROOF_FAILED");
    const stored = read(term)!;
    let res: ProveResponse;
    try {
      res = await prove({ identity: stored.identity, members: group.members, message: messageOf(formId), scope: scopeOf(offeringId), depth: CIRCUIT_DEPTH });
    } catch {
      throw new CredentialError("WORKER_FAILED");
    }
    if (res.ok) return { term, proof: res.proof };
    if (res.error === "NOT_A_MEMBER" && attempt === 0) {
      await reRegister(term);
      continue;
    }
    throw new CredentialError(res.error);
  }
  throw new CredentialError("NOT_A_MEMBER");
}
