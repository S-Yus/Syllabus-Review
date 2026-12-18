import { getDb } from "@/server/db/client";
import { logger } from "@/server/logger";

/**
 * DB の物理的な痕跡から投稿の順序・時刻を推定しにくくする処理（Phase 2D・2F、docs/TIMING_PRIVACY.md）。
 *
 * PostgreSQL は行ごとに挿入したトランザクションの ID（xmin）を持ち、テーブルファイル内の物理的な並びもおおむね
 * 挿入順になる。WAL（先行書き込みログ）には COMMIT 時刻がマイクロ秒単位で残る。DB のファイルやバックアップを
 * 入手した者は、これらとメール送信ログ等の時刻を突き合わせて「誰がいつ投稿したか」を推定できる可能性がある。
 *
 * - scrubInsertionOrder（日次）：匿名性に関わる表の全行を 1 つのトランザクションで更新し（全行の xmin が同一になる）、
 *   続けて主キー（ランダムな UUID / HMAC 値）の順に CLUSTER で並べ替える（物理的な並びが挿入順でなくなる）。
 * - rotateWal（毎時）：WAL を切り替えてチェックポイントを取る。postgres を wal_recycle=off で起動していれば、
 *   不要になった WAL ファイルはこの時点で削除され、COMMIT 時刻や削除済みレビューの本文が WAL に残る期間が短くなる。
 *
 * どちらも「推定しにくくする」ものであり、DB サーバーを実時間で監視できる者には効かない。前回の処理から次の処理までの
 * 間は従来どおり順序が残る。CLUSTER の実行中は対象表への読み書きが短時間待たされる。
 * 実行には DB の所有者権限（CLUSTER）と、pg_checkpoint ロールまたはスーパーユーザー（CHECKPOINT・pg_switch_wal）が必要。
 * 権限がない場合はエラー名のみを記録して続行する（他の定期処理を止めない）。
 */
export const SCRUB_TABLES = [
  { table: "reviews", column: "id", index: "reviews_pkey" },
  { table: "review_receipts", column: "review_id", index: "review_receipts_pkey" },
  { table: "review_submission_keys", column: "offering_id", index: "review_submission_keys_pkey" },
  { table: "review_flags", column: "id", index: "review_flags_pkey" },
  { table: "reports", column: "id", index: "reports_pkey" },
  { table: "report_submission_keys", column: "target_key", index: "report_submission_keys_pkey" },
  // 匿名の投稿権（D-26）。発行記録は照合値（HMAC）順に並べ替わり、反映の順序も残らない。
  // 構成員と根は葉の番号順（登録順。Merkle 木の構造上公開される順序）のまま xmin だけを揃える
  { table: "issuance_records", column: "tag", index: "issuance_records_pkey" },
  { table: "credential_members", column: "commitment", index: "credential_members_pkey" },
  { table: "credential_roots", column: "root", index: "credential_roots_pkey" },
] as const;

export async function scrubInsertionOrder(): Promise<{ ok: boolean; tables: number }> {
  const db = getDb();
  try {
    // 1) 全行を 1 トランザクションで更新して xmin を揃える。CLUSTER は同じトランザクション内で行うと
    //    更新前の行（削除中扱い）も新しいファイルに複写するため、更新をコミットしてから行う。
    await db.$transaction(SCRUB_TABLES.map((t) => db.$executeRawUnsafe(`UPDATE "${t.table}" SET "${t.column}" = "${t.column}"`)));
    // 2) 主キー順に物理的に並べ替える（テーブルファイルを作り直す。更新前の行は複写されない）
    for (const t of SCRUB_TABLES) await db.$executeRawUnsafe(`CLUSTER "${t.table}" USING "${t.index}"`);
    logger.info("job.storage_hygiene", { job: "scrub_insertion_order", count: SCRUB_TABLES.length });
    return { ok: true, tables: SCRUB_TABLES.length };
  } catch (e) {
    logger.warn("job.storage_hygiene_failed", { job: "scrub_insertion_order", errorName: (e as Error).name });
    return { ok: false, tables: 0 };
  }
}

export async function rotateWal(): Promise<{ ok: boolean }> {
  const db = getDb();
  try {
    await db.$queryRawUnsafe("SELECT pg_switch_wal()::text");
    await db.$executeRawUnsafe("CHECKPOINT");
    return { ok: true };
  } catch (e) {
    logger.warn("job.storage_hygiene_failed", { job: "rotate_wal", errorName: (e as Error).name });
    return { ok: false };
  }
}
