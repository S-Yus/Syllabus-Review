import { describe, expect, it } from "vitest";
import { getDb } from "@/server/db/client";
import { rotateWal, scrubInsertionOrder, SCRUB_TABLES } from "@/server/jobs/storage-hygiene";
import { createOffering, insertPublishedReviews } from "../helpers/flows";

/** 行の xmin（挿入したトランザクション ID）と物理位置（ctid）を取得する */
async function physical() {
  return getDb().$queryRawUnsafe<{ id: string; xmin: string; page: number; item: number }[]>(
    `SELECT id::text AS id, xmin::text AS xmin, (ctid::text::point)[0]::int AS page, (ctid::text::point)[1]::int AS item
       FROM reviews ORDER BY ctid`,
  );
}

describe("DB の挿入順の痕跡の除去（Phase 2F）", () => {
  it("別々のトランザクションで投稿された行の xmin と物理的な並びから挿入順が分かる → 処理後は分からない", async () => {
    const { offering } = await createOffering();
    await insertPublishedReviews(offering.id, 12);

    const before = await physical();
    expect(before).toHaveLength(12);
    // 処理前：行ごとに xmin が異なり、物理的な並びは挿入順（xmin の昇順）
    expect(new Set(before.map((r) => r.xmin)).size).toBe(12);
    const xs = before.map((r) => Number(r.xmin));
    expect(xs).toEqual([...xs].sort((a, b) => a - b));

    expect(await scrubInsertionOrder()).toEqual({ ok: true, tables: SCRUB_TABLES.length });

    const after = await physical();
    expect(after).toHaveLength(12);
    // 処理後：全行の xmin が同一（どの行が先に入ったか分からない）
    expect(new Set(after.map((r) => r.xmin)).size).toBe(1);
    // 物理的な並びは主キー（ランダム UUID）の順＝挿入順とは無関係
    const ids = after.map((r) => r.id);
    expect(ids).toEqual([...ids].sort());
    // 内容は変わらない
    expect(new Set(ids)).toEqual(new Set(before.map((r) => r.id)));
  });

  it("対象の表がすべて存在し、行がなくても失敗しない", async () => {
    const names = await getDb().$queryRawUnsafe<{ tablename: string }[]>(
      `SELECT tablename FROM pg_tables WHERE schemaname = 'public'`,
    );
    const set = new Set(names.map((n) => n.tablename));
    for (const t of SCRUB_TABLES) expect(set.has(t.table)).toBe(true);
    expect((await scrubInsertionOrder()).ok).toBe(true);
  });

  it("WAL の切り替えとチェックポイントが実行できる（テスト DB の利用者は権限を持つ）", async () => {
    expect(await rotateWal()).toEqual({ ok: true });
  });
});
