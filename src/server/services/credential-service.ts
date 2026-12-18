import { randomInt } from "node:crypto";
import rateLimits from "@config/rate-limits.json";
import { Group } from "@semaphore-protocol/group";
import { verifyProof, type SemaphoreProof } from "@semaphore-protocol/proof";
import {
  CIRCUIT_DEPTH,
  MAX_ISSUANCES_PER_TERM,
  isTermAccepting,
  messageOf,
  parseTerm,
  scopeOf,
  termCloseDate,
  termOfEndDate,
  termPurgeAfter,
  termsForSession,
} from "@/features/credentials/terms";
import { fieldElementSchema, type CredentialProofInput } from "@/features/credentials/schema";
import { getEnv } from "@/lib/config/env";
import { hmacHex } from "@/lib/crypto";
import { addDays, dateOnly, jstDateString } from "@/lib/dates";
import { AppError, Errors } from "@/lib/errors";
import { getDb } from "@/server/db/client";
import { logger } from "@/server/logger";
import { withRedis } from "@/server/redis/client";
import { RedisKeys, TTL } from "@/server/redis/keys";
import { consumeRateLimits } from "@/server/redis/rate-limit";
import type { SessionData } from "./session-service";

/**
 * 匿名の投稿権（Semaphore v4）と学期ごとの発行記録（DECISIONS D-19・D-26、docs/ANONYMOUS_CREDENTIALS_DESIGN.md）。
 *
 * - 利用者は端末で秘密（Identity）を作り、その commitment を学期のグループに登録する。登録は 1 アドレス 1 学期あたり
 *   MAX_ISSUANCES_PER_TERM 回まで（紛失時の再発行 1 回を含む）。回数は発行記録 `HMAC(鍵, 学期 ‖ 正規化メール)` で数える。
 * - 投稿時は「グループの一員である」ことと、開講クラスごとの nullifier をゼロ知識証明で示す。サーバーは commitment も
 *   発行記録も見ずに、nullifier の重複だけで 1 人 1 講義 1 件を判定する。
 * - 発行記録は登録時に DB へ書かない。Redis（揮発・TTL 付き）で数え、日次の一括処理で DB に反映する。
 *   DB の書き込み時刻・順序（xmin・WAL）から「どのアドレスがいつ登録したか」が投稿時刻と並ばないようにするため。
 * - 暗号処理は Semaphore のライブラリだけが行う。本ファイルは鍵の使い分け・回数・保存の規則のみを実装する。
 */

// --- 発行記録の照合値 ----------------------------------------------------------------

export function issuanceTag(term: string, normalizedEmail: string): string {
  return hmacHex(getEnv().ISSUANCE_TAG_SECRET, "issuance-v1", [term, normalizedEmail]);
}

/** ログイン時：これから使いうる学期の照合値（メールアドレス本体は保持しない） */
export function issuanceTagsForEmail(normalizedEmail: string, now = new Date()): Record<string, string> {
  const out: Record<string, string> = {};
  for (const term of termsForSession(jstDateString(now))) out[term] = issuanceTag(term, normalizedEmail);
  return out;
}

function pendingExpireAt(term: string): number {
  // 鍵ごとの TTL から登録時刻が分からないよう、同じ学期の鍵はすべて同じ絶対時刻に失効させる
  return Math.floor(new Date(`${termPurgeAfter(term)}T00:00:00Z`).getTime() / 1000);
}

/**
 * 発行の予約（Redis 上の未反映の回数を 1 増やす）。
 * 日次反映の世代（gen）が読み取り時から変わっていない・反映中でないときだけ加算し、DB の回数との合計が上限を超えれば取り消す。
 * 戻り値：1 以上＝予約できた／0＝上限／-1＝反映処理中（再試行）
 */
const RESERVE_LUA = `
if redis.call('EXISTS', KEYS[3]) == 1 then return -1 end
local gen = redis.call('GET', KEYS[2]) or '0'
if gen ~= ARGV[1] then return -1 end
local n = redis.call('INCR', KEYS[1])
redis.call('EXPIREAT', KEYS[1], ARGV[4])
if tonumber(ARGV[2]) + n > tonumber(ARGV[3]) then
  redis.call('DECR', KEYS[1])
  return 0
end
return n
`;

async function issuanceDbCount(term: string, tag: string): Promise<number> {
  const row = await getDb().issuanceRecord.findUnique({ where: { term_tag: { term, tag } }, select: { count: true } });
  return row?.count ?? 0;
}

async function reserveIssuance(term: string, tag: string): Promise<void> {
  const gen = (await withRedis((r) => r.get(RedisKeys.issuanceGen()))) ?? "0";
  const dbCount = await issuanceDbCount(term, tag);
  const res = Number(
    await withRedis((r) =>
      r.eval(
        RESERVE_LUA,
        3,
        RedisKeys.issuancePending(term, tag),
        RedisKeys.issuanceGen(),
        RedisKeys.issuanceFlushLock(),
        gen,
        String(dbCount),
        String(MAX_ISSUANCES_PER_TERM),
        String(pendingExpireAt(term)),
      ),
    ),
  );
  if (res === -1) throw new AppError("ISSUANCE_BUSY", 503, "混み合っています。少し待ってからもう一度お試しください。", undefined, 5);
  if (res === 0) {
    throw new AppError(
      "ALREADY_ISSUED",
      409,
      "このメールアドレスには、この学期の投稿権を発行済みです（学期ごとに再発行 1 回まで）。投稿権を保存した端末から投稿するか、端末間で移してください。",
    );
  }
}

async function releaseIssuance(term: string, tag: string): Promise<void> {
  await withRedis((r) => r.decr(RedisKeys.issuancePending(term, tag))).catch(() => undefined);
}

// --- グループ（Merkle 木） ----------------------------------------------------------------

/** 学期ごとの木のキャッシュ（同じプロセス内のみ。DB の構成員を正とし、件数と末尾が一致する場合だけ使う） */
const groupCache = new Map<string, { group: Group; last: string }>();

function buildGroup(term: string, commitments: string[]): Group {
  const cached = groupCache.get(term);
  const size = cached?.group.size ?? 0;
  // キャッシュが DB の先頭部分と一致する（件数以下で、同じ位置の末尾が同じ）なら残りだけ追加する
  if (cached && size <= commitments.length && (size === 0 || commitments[size - 1] === cached.last)) {
    for (const c of commitments.slice(size)) cached.group.addMember(BigInt(c));
    cached.last = commitments.at(-1) ?? "";
    return cached.group;
  }
  const group = new Group(commitments.map((c) => BigInt(c)));
  groupCache.set(term, { group, last: commitments.at(-1) ?? "" });
  return group;
}

/** テスト専用 */
export function clearGroupCacheForTests() {
  groupCache.clear();
}

async function appendMember(term: string, commitment: string): Promise<"added" | "exists"> {
  return getDb().$transaction(async (tx) => {
    // 学期ごとに直列化（葉の番号と根を一意に保つ）
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${`credential-group:${term}`}))::text`;
    const exists = await tx.credentialMember.findUnique({ where: { term_commitment: { term, commitment } }, select: { leafIndex: true } });
    if (exists) return "exists" as const;
    const members = await tx.credentialMember.findMany({ where: { term }, orderBy: { leafIndex: "asc" }, select: { commitment: true } });
    const commitments = members.map((m) => m.commitment);
    const group = buildGroup(term, commitments);
    if (group.size >= 2 ** CIRCUIT_DEPTH) throw new AppError("GROUP_FULL", 503, "この学期の登録数が上限に達しました。運営者にお問い合わせください。");
    group.addMember(BigInt(commitment));
    groupCache.set(term, { group, last: commitment });
    await tx.credentialMember.create({ data: { term, leafIndex: commitments.length, commitment } });
    await tx.credentialRoot.create({ data: { term, size: commitments.length + 1, root: group.root.toString() } });
    return "added" as const;
  }).catch((e) => {
    groupCache.delete(term); // 失敗時は木を作り直す
    throw e;
  });
}

// --- 登録 ------------------------------------------------------------------------------

export async function registerCommitment(session: SessionData, term: string, commitment: string, now = new Date()) {
  if (!parseTerm(term)) throw Errors.validation({ field: "term" });
  if (!isTermAccepting(term, jstDateString(now))) throw new AppError("TERM_CLOSED", 409, "この学期の投稿受付は終了しました。");
  const parsed = fieldElementSchema.safeParse(commitment);
  if (!parsed.success) throw Errors.validation({ field: "commitment" });

  const limit = await consumeRateLimits([{ scope: "credreg", subject: session.sid, rules: rateLimits.credentialRegister.perSession }]);
  if (!limit.allowed) throw Errors.rateLimited(limit.retryAfterSeconds);

  // 同じ commitment の再送（通信の再試行）は回数を増やさずに成功を返す
  const exists = await getDb().credentialMember.findUnique({ where: { term_commitment: { term, commitment } }, select: { leafIndex: true } });
  if (exists) return { term, status: "registered" as const };

  const tag = session.issuance[term];
  if (!tag) {
    throw new AppError("REAUTH_REQUIRED", 409, "この学期の投稿権を受け取るには、もう一度ログインしてください。");
  }
  await reserveIssuance(term, tag);
  try {
    await appendMember(term, commitment);
  } catch (e) {
    await releaseIssuance(term, tag);
    throw e;
  }
  return { term, status: "registered" as const };
}

// --- グループの取得（端末で Merkle 経路を計算するため全構成員を返す） --------------------------

export async function getGroupSnapshot(session: SessionData, term: string) {
  if (!parseTerm(term)) throw Errors.validation({ field: "term" });
  const limit = await consumeRateLimits([{ scope: "credgroup", subject: session.sid, rules: rateLimits.credentialGroup.perSession }]);
  if (!limit.allowed) throw Errors.rateLimited(limit.retryAfterSeconds);
  const db = getDb();
  const latest = await db.credentialRoot.findFirst({ where: { term }, orderBy: { size: "desc" }, select: { size: true, root: true } });
  if (!latest) return { term, depth: CIRCUIT_DEPTH, size: 0, root: null, members: [] as string[] };
  const members = await db.credentialMember.findMany({
    where: { term, leafIndex: { lt: latest.size } },
    orderBy: { leafIndex: "asc" },
    select: { commitment: true },
  });
  // 端末が「自分の commitment の経路」をサーバーに尋ねない設計（尋ねると投稿と commitment が結び付く）。全員分を返す
  return { term, depth: CIRCUIT_DEPTH, size: latest.size, root: latest.root, members: members.map((m) => m.commitment) };
}

// --- 投稿時の検証 ---------------------------------------------------------------------------

const INVALID = () => new AppError("CREDENTIAL_INVALID", 400, "投稿権を確認できませんでした。ページを再読み込みして、もう一度お試しください。");

export function termOfOffering(offering: { endDate: Date }): string {
  return termOfEndDate(dateOnly(offering.endDate)!);
}

/**
 * 証明を検証し、重複判定に使う nullifier と、その保存期限（受付終了の翌日）を返す。
 * 証明はメッセージ＝フォーム ID（セッション・開講クラスに結び付く）に束縛され、スコープ＝開講クラスで nullifier が決まる。
 */
export async function verifyReviewCredential(
  input: { offeringId: string; endDate: Date; formId: string; credential: CredentialProofInput | undefined },
  now = new Date(),
): Promise<{ nullifier: string; keyExpiresDate: Date }> {
  const term = termOfOffering({ endDate: input.endDate });
  if (!isTermAccepting(term, jstDateString(now))) {
    throw new AppError("TERM_CLOSED", 409, "この講義の投稿受付は終了しました（学期ごとの受付期間を過ぎています）。");
  }
  const c = input.credential;
  if (!c) throw new AppError("CREDENTIAL_REQUIRED", 400, "投稿権がありません。ページを再読み込みして、もう一度お試しください。");
  const p = c.proof;
  if (c.term !== term) throw INVALID();
  if (p.merkleTreeDepth !== CIRCUIT_DEPTH) throw INVALID();
  if (p.scope !== scopeOf(input.offeringId)) throw INVALID();
  if (p.message !== messageOf(input.formId)) throw INVALID();
  const root = await getDb().credentialRoot.findFirst({ where: { term, root: p.merkleTreeRoot }, select: { size: true } });
  if (!root) throw INVALID();
  let ok = false;
  try {
    ok = await verifyProof(p as SemaphoreProof);
  } catch {
    ok = false;
  }
  if (!ok) throw INVALID();
  const close = new Date(`${termCloseDate(term)}T00:00:00Z`);
  return { nullifier: p.nullifier, keyExpiresDate: addDays(close, 1) };
}

// --- 日次処理 -------------------------------------------------------------------------------

function shuffle<T>(a: T[]): T[] {
  for (let i = a.length - 1; i > 0; i--) {
    const j = randomInt(0, i + 1);
    [a[i], a[j]] = [a[j]!, a[i]!];
  }
  return a;
}

/**
 * Redis 上の未反映の発行回数を DB に一括反映する（日次。保存データの時刻整理の前に実行）。
 * 1 トランザクション・無作為な順序で書き込むため、DB からは登録の時刻・順序が分からない。
 */
export async function flushIssuanceRecords(): Promise<{ ok: boolean; flushed: number }> {
  const locked = await withRedis((r) => r.set(RedisKeys.issuanceFlushLock(), "1", "EX", 120, "NX"));
  if (locked !== "OK") return { ok: false, flushed: 0 };
  const bumpGen = () =>
    withRedis((r) => r.multi().incr(RedisKeys.issuanceGen()).expire(RedisKeys.issuanceGen(), TTL.issuanceGenSeconds).exec());
  const taken: { key: string; term: string; tag: string; n: number }[] = [];
  try {
    await bumpGen();
    const keys: string[] = [];
    await withRedis(async (r) => {
      let cursor = "0";
      do {
        const [next, batch] = await r.scan(cursor, "MATCH", RedisKeys.issuancePending("*", "*"), "COUNT", 500);
        cursor = next;
        keys.push(...batch);
      } while (cursor !== "0");
    });
    for (const key of keys) {
      const raw = await withRedis((r) => r.getdel(key));
      const n = Number(raw ?? 0);
      const m = /^iss:p:(20\d{2}[SA]):([0-9a-f]{64})$/.exec(key);
      if (!m || n <= 0) continue;
      taken.push({ key, term: m[1]!, tag: m[2]!, n });
    }
    if (taken.length > 0) {
      const rows = shuffle([...taken]);
      await getDb().$transaction(
        rows.map(
          (t) => getDb().$executeRaw`INSERT INTO "issuance_records" ("term", "tag", "count") VALUES (${t.term}, ${t.tag}, ${t.n})
            ON CONFLICT ("term", "tag") DO UPDATE SET "count" = "issuance_records"."count" + EXCLUDED."count"`,
        ),
      );
    }
    logger.info("job.issuance_flush", { job: "issuance_flush", count: taken.length });
    return { ok: true, flushed: taken.length };
  } catch (e) {
    // DB に書けなかった分は Redis に戻す（次回の反映で再試行）
    for (const t of taken) {
      await withRedis((r) => r.multi().incrby(t.key, t.n).expireat(t.key, pendingExpireAt(t.term)).exec()).catch(() => undefined);
    }
    logger.warn("job.issuance_flush_failed", { job: "issuance_flush", errorName: (e as Error)?.name });
    return { ok: false, flushed: 0 };
  } finally {
    await bumpGen().catch(() => undefined);
    await withRedis((r) => r.del(RedisKeys.issuanceFlushLock())).catch(() => undefined);
  }
}

/** 受付終了＋猶予を過ぎた学期の発行記録・グループ・根を学期ごと削除する */
export async function purgeExpiredCredentialTerms(now = new Date()): Promise<{ terms: string[]; deleted: number }> {
  const db = getDb();
  const today = jstDateString(now);
  const rows = await db.$queryRaw<{ term: string }[]>`
    SELECT DISTINCT "term" FROM "issuance_records"
    UNION SELECT DISTINCT "term" FROM "credential_members"
    UNION SELECT DISTINCT "term" FROM "credential_roots"`;
  const expired = rows.map((r) => r.term).filter((t) => parseTerm(t) && termPurgeAfter(t) < today);
  if (expired.length === 0) return { terms: [], deleted: 0 };
  const [a, b, c] = await db.$transaction([
    db.issuanceRecord.deleteMany({ where: { term: { in: expired } } }),
    db.credentialMember.deleteMany({ where: { term: { in: expired } } }),
    db.credentialRoot.deleteMany({ where: { term: { in: expired } } }),
  ]);
  for (const t of expired) groupCache.delete(t);
  return { terms: expired, deleted: a.count + b.count + c.count };
}
