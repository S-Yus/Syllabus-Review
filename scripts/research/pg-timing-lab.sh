#!/bin/sh
# ANON-04 の検証：PostgreSQL の物理層に残る投稿の順序・時刻と、その緩和策の効果。
# 使い捨てのコンテナ内で実行する（本番 DB では実行しないこと）。
#   docker cp scripts/research/pg-timing-lab.sh <コンテナ>:/tmp/ && docker exec -e PGUSER=sit <コンテナ> sh /tmp/pg-timing-lab.sh
set -eu
P="psql -U ${PGUSER:-sit} -v ON_ERROR_STOP=1 -X -q"
$P -d postgres -c "DROP DATABASE IF EXISTS timing_lab" -c "CREATE DATABASE timing_lab"
D="$P -d timing_lab"
$D -c "CREATE TABLE reviews (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), body text, created_date date DEFAULT current_date)" \
   -c "CREATE TABLE submission_keys (offering text, nullifier text, PRIMARY KEY (offering, nullifier))"
echo "== 1. 3 件を別々のトランザクションで投稿（現行：レビューと nullifier を同一トランザクションで挿入）"
for i in 1 2 3; do
  $D -c "BEGIN; INSERT INTO reviews(body) VALUES ('review-$i'); INSERT INTO submission_keys VALUES ('off-A', md5('n$i')); COMMIT;"
  sleep 1
done
$D -c "SELECT 'reviews' t, xmin::text::bigint AS xmin, ctid, body FROM reviews UNION ALL SELECT 'submission_keys', xmin::text::bigint, ctid, nullifier FROM submission_keys ORDER BY 2, 1"
echo "== 2. WAL のコミット記録（xid → コミット時刻）"
SEG=$($D -tAc "SELECT pg_walfile_name(pg_current_wal_lsn())")
XIDS=$($D -tAc "SELECT string_agg(xmin::text, '|') FROM reviews")
pg_waldump "$PGDATA/pg_wal/$SEG" 2>/dev/null | grep -E "desc: COMMIT" | grep -E "tx: *($XIDS)," | sed -E 's/.*tx: *([0-9]+),.*desc: COMMIT ([^;]*).*/xid=\1 commit=\2/'
echo "== 3. 緩和策 M1：一括書き換え（全行を 1 トランザクションで更新）＋ランダムな ID 順に物理的に並べ替え"
$D -c "SELECT body, xmin FROM reviews" -c "BEGIN; UPDATE reviews SET body = body; UPDATE submission_keys SET nullifier = nullifier; COMMIT;" \
   -c "CLUSTER reviews USING reviews_pkey" -c "CLUSTER submission_keys USING submission_keys_pkey" \
   -c "SELECT 'reviews' t, xmin::text::bigint AS xmin, ctid, body FROM reviews UNION ALL SELECT 'submission_keys', xmin::text::bigint, ctid, nullifier FROM submission_keys"
# WAL ファイルへの残存は scripts/research/pg-wal-residue.sh（ホスト側で検索する。busybox grep は 16MB のバイナリで見落とすため使わない）
$P -d postgres -c "DROP DATABASE timing_lab"
echo "== 完了（wal_recycle は既定値に戻した）"
