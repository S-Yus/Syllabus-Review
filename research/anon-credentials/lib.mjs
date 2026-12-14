/**
 * 匿名投稿券 PoC（方式 B：RFC 9474 RSA ブラインド署名）。本番コードからは参照しない。
 *
 * 暗号処理はすべて @cloudflare/blindrsa-ts（RFC 9474 の RSABSSA-SHA384-PSS-Randomized）に任せ、
 * 独自の暗号方式は実装しない。この PoC が追加するのは「どの鍵で何に署名するか」の運用規則だけ。
 *
 *   発行（Issuer）：OTP 済みのメールアドレスに、学期ごとに 1 回だけ、全開講クラス分の券に署名する。
 *                   開講クラスごとに別の鍵を使い、券の対象を鍵で固定する（ブラインド化された中身は見えないため）。
 *                   重複発行の防止に「学期鍵による HMAC(メール)」の記録を残す（＝新たな保存情報。運営者の承認が必要）。
 *   投稿（ReviewServer）：券の署名を開講クラスの鍵で検証し、券のハッシュを開講クラスごとの使用済み記録に入れる。
 *
 * Issuer の記録と ReviewServer の記録には共通の値がない（RFC 9474 のブラインド性）。
 */
import { createHash, createHmac, randomBytes, webcrypto } from "node:crypto";
import { RSABSSA } from "@cloudflare/blindrsa-ts";

const suite = () => RSABSSA.SHA384.PSS.Randomized();
const enc = new TextEncoder();
const TOKEN_PREFIX = "sit-review-token-v1";

export const hex = (u8) => Buffer.from(u8).toString("hex");
const concat = (...parts) => {
  const out = new Uint8Array(parts.reduce((s, p) => s + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
};

/** 券の本文：接頭辞 ‖ 学期 ‖ 開講クラス ‖ 32 バイト乱数（クライアントが生成し、発行者には見せない） */
export function tokenMessage(termId, offeringId, nonce = randomBytes(32)) {
  return concat(enc.encode(`${TOKEN_PREFIX}|${termId}|${offeringId}|`), nonce);
}
function parseMessage(prepared) {
  // RFC 9474 の Randomized 方式では先頭 32 バイトが prepare() の乱数
  const body = Buffer.from(prepared.subarray(32));
  const text = body.subarray(0, body.length - 32).toString("utf8");
  const [prefix, termId, offeringId] = text.split("|");
  return { prefix, termId, offeringId };
}

export class Issuer {
  /**
   * @param {{ termId: string, offeringIds: string[], dedupe?: boolean, maxIssuancesPerEmail?: number }} opts
   *  dedupe=false は「重複発行の記録を持たない」比較用の設定（再認証で何度でも発行される）。
   */
  constructor({ termId, offeringIds, dedupe = true, maxIssuancesPerEmail = 1 }) {
    this.termId = termId;
    this.offeringIds = [...offeringIds];
    this.dedupe = dedupe;
    this.maxIssuancesPerEmail = maxIssuancesPerEmail;
    /** 学期ごとの重複防止鍵（学期終了後に記録とともに破棄する） */
    this.termKey = randomBytes(32);
    /** 発行記録：HMAC(学期鍵, メール) → 発行回数。時刻は持たない */
    this.issued = new Map();
    /** 発行者が見たもの（監査用の写し：連結可能性の検証に使う） */
    this.transcript = [];
    this.keys = new Map();
  }

  async init() {
    for (const id of this.offeringIds) {
      this.keys.set(id, await RSABSSA.SHA384.generateKey({ modulusLength: 2048, publicExponent: Uint8Array.from([1, 0, 1]) }));
    }
    return this;
  }

  /** 公開鍵の一覧（全利用者に同じものを配る。利用者ごとに鍵を変える「タグ付け」を防ぐため、ハッシュを公開して照合できるようにする） */
  async publicKeyDirectory() {
    const dir = {};
    for (const [id, kp] of this.keys) dir[id] = kp.publicKey;
    const spki = await Promise.all(this.offeringIds.map(async (id) => hex(new Uint8Array(await webcrypto.subtle.exportKey("spki", dir[id])))));
    const digest = createHash("sha256").update(spki.join(",")).digest("hex");
    return { termId: this.termId, keys: dir, digest };
  }

  issuanceTag(normalizedEmail) {
    return createHmac("sha256", this.termKey).update(`issuance-v1|${this.termId}|${normalizedEmail}`).digest("hex");
  }

  /**
   * @param {string} verifiedEmail OTP で受信確認済みのアドレス（この PoC では検証済みとして渡す）
   * @param {{ offeringId: string, blindedMsg: Uint8Array }[]} requests
   */
  async issue(verifiedEmail, requests) {
    const email = verifiedEmail.trim().toLowerCase();
    // 一部の開講クラスだけを要求すると、履修予定（投稿予定）が発行者に分かる。全開講クラスちょうど 1 枚ずつを必須にする
    const ids = requests.map((r) => r.offeringId).sort();
    const expected = [...this.offeringIds].sort();
    if (ids.length !== expected.length || ids.some((id, i) => id !== expected[i])) throw new Error("ALL_OFFERINGS_REQUIRED");
    if (this.dedupe) {
      const tag = this.issuanceTag(email);
      const n = this.issued.get(tag) ?? 0;
      if (n >= this.maxIssuancesPerEmail) throw new Error("ALREADY_ISSUED");
      this.issued.set(tag, n + 1);
    }
    const out = [];
    for (const r of requests) {
      const blindSig = await suite().blindSign(this.keys.get(r.offeringId).privateKey, r.blindedMsg);
      this.transcript.push({ offeringId: r.offeringId, blindedMsg: hex(r.blindedMsg), blindSig: hex(blindSig) });
      out.push({ offeringId: r.offeringId, blindSig });
    }
    return out;
  }
}

export class Client {
  constructor(directory) {
    this.dir = directory;
    this.pending = new Map();
    /** 端末に保存する券（実装では IndexedDB。紛失すると再発行できない＝方式の代償） */
    this.tokens = new Map();
  }
  async buildRequests() {
    const reqs = [];
    for (const [offeringId, pk] of Object.entries(this.dir.keys)) {
      const prepared = suite().prepare(tokenMessage(this.dir.termId, offeringId));
      const { blindedMsg, inv } = await suite().blind(pk, prepared);
      this.pending.set(offeringId, { prepared, inv });
      reqs.push({ offeringId, blindedMsg });
    }
    return reqs;
  }
  async finalize(responses) {
    for (const { offeringId, blindSig } of responses) {
      const p = this.pending.get(offeringId);
      const sig = await suite().finalize(this.dir.keys[offeringId], p.prepared, blindSig, p.inv);
      this.tokens.set(offeringId, { msg: p.prepared, sig });
    }
    this.pending.clear();
  }
}

export class ReviewServer {
  constructor(directory) {
    this.dir = directory;
    /** 開講クラスごとの使用済み券（SHA-256(券本文)）。投稿 ID とは別表・時刻なし（現行の nullifier 表と同じ扱い） */
    this.spent = new Map();
    this.reviews = [];
  }
  async submit(offeringId, token, review) {
    const pk = this.dir.keys[offeringId];
    if (!pk) throw new Error("UNKNOWN_OFFERING");
    const meta = parseMessage(token.msg);
    if (meta.prefix !== TOKEN_PREFIX || meta.termId !== this.dir.termId || meta.offeringId !== offeringId) throw new Error("TOKEN_SCOPE_MISMATCH");
    if (!(await suite().verify(pk, token.sig, token.msg))) throw new Error("INVALID_TOKEN");
    const nullifier = createHash("sha256").update(token.msg).digest("hex");
    const set = this.spent.get(offeringId) ?? new Set();
    if (set.has(nullifier)) throw new Error("DUPLICATE_REVIEW");
    set.add(nullifier);
    this.spent.set(offeringId, set);
    this.reviews.push({ offeringId, ...review });
    return { ok: true };
  }
}

/** 全開講クラス分の券を取得する一連の流れ（OTP 認証は済んでいる前提） */
export async function obtainTokens(issuer, directory, email) {
  const c = new Client(directory);
  const reqs = await c.buildRequests();
  const res = await issuer.issue(email, reqs);
  await c.finalize(res);
  return c;
}
