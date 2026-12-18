/**
 * 匿名の投稿権（Semaphore v4）と学期ごとの発行記録（DECISIONS D-19・D-26）。
 * 証明はブラウザと同じ証明鍵（public/zk）で Node 上で実際に生成・検証する。
 */
import { Identity } from "@semaphore-protocol/identity";
import { describe, expect, it } from "vitest";
import * as groupRoute from "@/app/api/credentials/groups/[term]/route";
import * as registerRoute from "@/app/api/credentials/register/route";
import * as reviewsRoute from "@/app/api/reviews/route";
import { MAX_ISSUANCES_PER_TERM, termCloseDate, termPurgeAfter } from "@/features/credentials/terms";
import { randomToken } from "@/lib/crypto";
import { jstDateString } from "@/lib/dates";
import { getDb } from "@/server/db/client";
import { getRedis } from "@/server/redis/client";
import { RedisKeys } from "@/server/redis/keys";
import { flushIssuanceRecords, issuanceTag, purgeExpiredCredentialTerms, termOfOffering } from "@/server/services/credential-service";
import { validFields } from "../helpers/fixtures";
import { CONFIRMATIONS, backdateFormSession, createOffering, ensureCredential, login, openForm, proveFor, submitReview } from "../helpers/flows";
import { TestClient } from "../helpers/http";

async function register(c: TestClient, term: string, commitment = new Identity().commitment.toString()) {
  return c.call<{ status?: string; error?: { code: string } }>(registerRoute.POST, { body: { term, commitment } });
}

/** 同じアドレスで別の端末（新しい TestClient）からログインする。OTP のレート制限は時間経過を模して消す */
async function loginAgain(email: string, ip: string) {
  const redis = getRedis();
  const rl = await redis.keys("rl:otp:*");
  if (rl.length) await redis.del(...rl);
  return login(new TestClient(ip), email);
}

describe("発行記録：1 アドレス 1 学期あたりの発行回数", () => {
  it(`同じアドレスへの発行は学期あたり ${MAX_ISSUANCES_PER_TERM} 回まで（端末の紛失時の再発行 1 回を含む）`, async () => {
    const { offering } = await createOffering();
    const term = termOfOffering(offering);
    const email = "st910001@shibaura-it.ac.jp";
    const d1 = await login(new TestClient("198.51.100.61"), email);
    expect((await ensureCredential(d1, term))!.status).toBe(200);
    const d2 = await loginAgain(email, "198.51.100.62");
    expect((await ensureCredential(d2, term))!.status).toBe(200);
    const d3 = await loginAgain(email, "198.51.100.63");
    const third = await ensureCredential(d3, term);
    expect(third!.status).toBe(409);
    expect((third!.json as { error: { code: string } }).error.code).toBe("ALREADY_ISSUED");
    // 別のアドレスには影響しない
    const other = await login(new TestClient("198.51.100.64"));
    expect((await ensureCredential(other, term))!.status).toBe(200);
  });

  it("同じ commitment の再送（通信の再試行）は回数を増やさない", async () => {
    const { offering } = await createOffering();
    const term = termOfOffering(offering);
    const c = await login(new TestClient("198.51.100.65"), "st910002@shibaura-it.ac.jp");
    const commitment = new Identity().commitment.toString();
    expect((await register(c, term, commitment)).status).toBe(200);
    expect((await register(c, term, commitment)).status).toBe(200);
    expect((await register(c, term, commitment)).status).toBe(200);
    expect(await getDb().credentialMember.count({ where: { term } })).toBe(1);
    // 再発行の枠（2 回目）は残っている
    expect((await register(c, term)).status).toBe(200);
    expect((await register(c, term)).status).toBe(409);
  });

  it("登録時には DB に発行記録を書かず、日次の一括反映で書く。反映後も上限は維持される", async () => {
    const { offering } = await createOffering();
    const term = termOfOffering(offering);
    const email = "st910003@shibaura-it.ac.jp";
    const c = await login(new TestClient("198.51.100.66"), email);
    expect((await register(c, term)).status).toBe(200);
    expect(await getDb().issuanceRecord.count()).toBe(0);
    const tag = issuanceTag(term, email);
    expect(await getRedis().get(RedisKeys.issuancePending(term, tag))).toBe("1");

    const flushed = await flushIssuanceRecords();
    expect(flushed).toEqual({ ok: true, flushed: 1 });
    expect(await getRedis().get(RedisKeys.issuancePending(term, tag))).toBeNull();
    const rec = await getDb().issuanceRecord.findUniqueOrThrow({ where: { term_tag: { term, tag } } });
    expect(rec.count).toBe(1);
    // 保存されるのは学期・照合値・回数のみ（メールアドレス本体は含まない）
    expect(JSON.stringify(rec)).not.toContain("st910003");

    expect((await register(c, term)).status).toBe(200); // 再発行（2 回目）
    expect((await register(c, term)).status).toBe(409); // DB の 1 回＋Redis の 1 回で上限
    await flushIssuanceRecords();
    expect((await getDb().issuanceRecord.findUniqueOrThrow({ where: { term_tag: { term, tag } } })).count).toBe(2);
    expect((await register(c, term)).status).toBe(409);
  });

  it("日次反映の最中・前後の世代が変わった登録は、二重計上を避けるため再試行を求める（503）", async () => {
    const { offering } = await createOffering();
    const term = termOfOffering(offering);
    const c = await login(new TestClient("198.51.100.67"));
    await getRedis().set(RedisKeys.issuanceFlushLock(), "1", "EX", 60);
    const r = await register(c, term);
    expect(r.status).toBe(503);
    expect((r.json as { error: { code: string } }).error.code).toBe("ISSUANCE_BUSY");
    expect(await getDb().credentialMember.count()).toBe(0);
    await getRedis().del(RedisKeys.issuanceFlushLock());
    expect((await register(c, term)).status).toBe(200);
  });

  it("未反映の回数の鍵は学期ごとに同じ絶対時刻で失効する（TTL から登録時刻が分からない）", async () => {
    const { offering } = await createOffering();
    const term = termOfOffering(offering);
    const a = await login(new TestClient("198.51.100.68"), "st910004@shibaura-it.ac.jp");
    expect((await register(a, term)).status).toBe(200);
    await new Promise((r) => setTimeout(r, 1100));
    const b = await login(new TestClient("198.51.100.69"), "st910005@shibaura-it.ac.jp");
    expect((await register(b, term)).status).toBe(200);
    const redis = getRedis();
    const ta = await redis.expiretime(RedisKeys.issuancePending(term, issuanceTag(term, "st910004@shibaura-it.ac.jp")));
    const tb = await redis.expiretime(RedisKeys.issuancePending(term, issuanceTag(term, "st910005@shibaura-it.ac.jp")));
    expect(ta).toBeGreaterThan(0);
    expect(ta).toBe(tb);
    expect(ta).toBe(Date.parse(`${termPurgeAfter(term)}T00:00:00Z`) / 1000);
  });

  it("セッションに照合値の無い学期（ログイン後に受付が始まった学期など）は再ログインを求める", async () => {
    const c = await login(new TestClient("198.51.100.70"));
    const year = Number(jstDateString().slice(0, 4)) + 3;
    const r = await register(c, `${year}S`);
    expect(r.status).toBe(409);
    expect((r.json as { error: { code: string } }).error.code).toBe("REAUTH_REQUIRED");
  });

  it("受付を終えた学期・不正な形式は登録できない", async () => {
    const c = await login(new TestClient("198.51.100.71"));
    expect((await register(c, "2020S")).status).toBe(409);
    expect((await register(c, "2026X")).status).toBe(422);
    expect((await register(c, termOfOffering((await createOffering()).offering), "0")).status).toBe(422);
    // 数値以外（指数表記など）も 500 にならずに 422
    expect((await register(c, termOfOffering((await createOffering()).offering), "1e5")).status).toBe(422);
    expect((await register(c, termOfOffering((await createOffering()).offering), "21888242871839275222246405745257275088548364400416034343698204186575808495617")).status).toBe(422);
  });

  it("照合値はセッション（Redis）に平文で置かない", async () => {
    const email = "st910006@shibaura-it.ac.jp";
    await login(new TestClient("198.51.100.72"), email);
    const { offering } = await createOffering();
    const tag = issuanceTag(termOfOffering(offering), email);
    const redis = getRedis();
    for (const k of await redis.keys("sess:*")) expect(await redis.get(k)).not.toContain(tag);
  });
});

describe("グループ（全構成員）の取得", () => {
  it("認証が必要。全構成員を返し、端末は自分の位置をサーバーに示さない", async () => {
    const { offering } = await createOffering();
    const term = termOfOffering(offering);
    const anon = new TestClient("198.51.100.73");
    expect((await anon.call(groupRoute.GET, { params: { term } })).status).toBe(401);
    const c = await login(new TestClient("198.51.100.74"));
    await ensureCredential(c, term);
    const other = await login(new TestClient("198.51.100.75"));
    await ensureCredential(other, term);
    const g = await c.call<{ members: string[]; size: number; root: string; depth: number }>(groupRoute.GET, { params: { term } });
    expect(g.status).toBe(200);
    expect(g.json.size).toBe(2);
    expect(g.json.members).toHaveLength(2);
    expect(g.json.depth).toBe(16);
    expect(await getDb().credentialRoot.count({ where: { term, root: g.json.root } })).toBe(1);
  });
});

describe("投稿時の証明の検証", () => {
  async function prepared(ip: string) {
    const { offering } = await createOffering();
    const c = await login(new TestClient(ip));
    const form = await openForm(c, offering.id);
    await backdateFormSession(form.formId, 120);
    return { c, offering, form };
  }
  const post = async (c: TestClient, offeringId: string, formId: string, credential: unknown) => {
    // 投稿のレート制限（10 分 3 回）は検証の対象外なので、試行ごとに計数を消す
    const rl = await getRedis().keys("rl:review:*");
    if (rl.length) await getRedis().del(...rl);
    return c.call<{ error?: { code: string } }>(reviewsRoute.POST, {
      body: { ...validFields(), offeringId, formId, clientNonce: randomToken(32), confirmations: CONFIRMATIONS, ...(credential ? { credential } : {}) },
    });
  };

  it("証明がなければ拒否（CREDENTIAL_REQUIRED）", async () => {
    const { c, offering, form } = await prepared("198.51.100.76");
    const r = await post(c, offering.id, form.formId, null);
    expect(r.status).toBe(400);
    expect(r.json.error!.code).toBe("CREDENTIAL_REQUIRED");
  });

  it("別の講義用の証明・別のフォーム用の証明・改ざんした証明・知らない根・異なる回路の深さは拒否", async () => {
    const { c, offering, form } = await prepared("198.51.100.77");
    const other = (await createOffering()).offering;
    const term = form.credentialTerm;
    const otherForm = await openForm(c, offering.id);

    const wrongScope = await proveFor(c, term, other.id, form.formId);
    const wrongMessage = await proveFor(c, term, offering.id, otherForm.formId);
    const good = await proveFor(c, term, offering.id, form.formId);
    const tampered = { ...good, proof: { ...good.proof, points: [...good.proof.points.slice(0, 7), (BigInt(good.proof.points[7]!) + 1n).toString()] } };
    const unknownRoot = { ...good, proof: { ...good.proof, merkleTreeRoot: "12345" } };
    const wrongDepth = { ...good, proof: { ...good.proof, merkleTreeDepth: 20 } };
    const wrongNullifier = { ...good, proof: { ...good.proof, nullifier: "777" } };
    for (const bad of [wrongScope, wrongMessage, tampered, unknownRoot, wrongDepth, wrongNullifier]) {
      const r = await post(c, offering.id, form.formId, bad);
      expect(r.status, JSON.stringify(r.json)).toBe(400);
      expect(r.json.error!.code).toBe("CREDENTIAL_INVALID");
    }
    expect(await getDb().review.count()).toBe(0);
    // 正しい証明は通る
    expect((await post(c, offering.id, form.formId, good)).status).toBe(200);
  });

  it("証明は別のセッションのフォームに流用できない（メッセージ＝フォーム ID）", async () => {
    const { c, offering, form } = await prepared("198.51.100.78");
    const proof = await proveFor(c, form.credentialTerm, offering.id, form.formId);
    const thief = await login(new TestClient("198.51.100.79"));
    const thiefForm = await openForm(thief, offering.id);
    await backdateFormSession(thiefForm.formId, 120);
    // 他人のフォーム ID では、セッションとフォームの所有者が一致しない
    expect((await post(thief, offering.id, form.formId, proof)).status).toBe(403);
    // 自分のフォーム ID では、証明のメッセージが一致しない
    expect((await post(thief, offering.id, thiefForm.formId, proof)).status).toBe(400);
  });

  it("同じ端末の秘密は、別のセッション（再ログイン）でも同じ講義には 1 件まで", async () => {
    const { offering } = await createOffering();
    const term = termOfOffering(offering);
    const email = "st910007@shibaura-it.ac.jp";
    const c1 = await login(new TestClient("198.51.100.80"), email);
    expect((await submitReview(c1, offering.id)).status).toBe(200);
    // 同じ端末（秘密を保持）で再ログインして投稿 → nullifier が同じなので拒否
    const redis = getRedis();
    const rl = await redis.keys("rl:otp:*");
    if (rl.length) await redis.del(...rl);
    await login(c1, email);
    const again = await submitReview(c1, offering.id);
    expect(again.status).toBe(409);
    expect(await getDb().credentialMember.count({ where: { term } })).toBe(1);
  });

  it("受付を終えた学期の講義には投稿できない（フォームにも受付状況を返す）", async () => {
    const { offering } = await createOffering({ endDaysAgo: 900 });
    const c = await login(new TestClient("198.51.100.81"));
    const form = await openForm(c, offering.id);
    expect((form as unknown as { accepting: boolean }).accepting).toBe(false);
    const r = await submitReview(c, offering.id);
    expect(r.status).toBe(409);
    expect((r.json as unknown as { error: { code: string } }).error.code).toBe("TERM_CLOSED");
    expect(termCloseDate(termOfOffering(offering)) < jstDateString()).toBe(true);
  });
});

describe("学期の削除", () => {
  it("受付終了＋猶予を過ぎた学期の発行記録・構成員・根を学期ごと削除し、受付中の学期は残す", async () => {
    const db = getDb();
    const { offering } = await createOffering();
    const current = termOfOffering(offering);
    const c = await login(new TestClient("198.51.100.82"));
    await ensureCredential(c, current);
    await flushIssuanceRecords();
    await db.issuanceRecord.create({ data: { term: "2020S", tag: "a".repeat(64), count: 1 } });
    await db.credentialMember.create({ data: { term: "2020S", leafIndex: 0, commitment: "1" } });
    await db.credentialRoot.create({ data: { term: "2020S", size: 1, root: "1" } });
    const res = await purgeExpiredCredentialTerms();
    expect(res.terms).toEqual(["2020S"]);
    expect(res.deleted).toBe(3);
    expect(await db.issuanceRecord.count({ where: { term: "2020S" } })).toBe(0);
    expect(await db.credentialMember.count({ where: { term: current } })).toBe(1);
    expect(await db.issuanceRecord.count({ where: { term: current } })).toBe(1);
  });
});
