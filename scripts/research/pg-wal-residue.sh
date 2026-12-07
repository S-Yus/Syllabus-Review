#!/bin/sh
# ANON-04：削除・VACUUM・チェックポイントの後も、投稿の記録（本文とコミット時刻）が pg_wal に残るかを調べる。
# 使い捨ての PostgreSQL コンテナに対してのみ実行すること。WAL はホストにコピーして Python で検索する。
#   sh scripts/research/pg-wal-residue.sh <コンテナ名> <作業ディレクトリ>
set -eu
C=$1
W=$2
psql_() { docker exec "$C" psql -U "${PGUSER:-sit}" -X -q -v ON_ERROR_STOP=1 "$@"; }
psql_ -d postgres -c "DROP DATABASE IF EXISTS wal_lab" -c "CREATE DATABASE wal_lab"
psql_ -d wal_lab -c "CREATE TABLE reviews (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), body text)"
count() {
  rm -rf "$W/pg_wal"
  docker cp "$C:/var/lib/postgresql/data/pg_wal" "$W/" >/dev/null
  python3 -c "
import glob, sys
fs = sorted(glob.glob('$W/pg_wal/0*'))
hits = sum(1 for f in fs if open(f, 'rb').read().count(b'$1') > 0)
print(f'{hits}/{len(fs)}')"
}
probe() {
  M="MARKER$1$2$(date +%s)"
  psql_ -d wal_lab -c "INSERT INTO reviews(body) VALUES ('$M')" -c "DELETE FROM reviews WHERE body = '$M'" -c "VACUUM reviews" -c "CHECKPOINT"
  if [ "$2" = rotate ]; then
    for k in 1 2; do psql_ -d wal_lab -c "SELECT pg_switch_wal()" -c "CHECKPOINT" >/dev/null; done
  fi
  echo "wal_recycle=$1 対策=$2：行の削除・VACUUM・チェックポイント後に記録を含む pg_wal ファイル = $(count "$M")"
}
psql_ -d postgres -c "ALTER SYSTEM SET wal_recycle = on" -c "SELECT pg_reload_conf()" >/dev/null
probe on none
probe on rotate
psql_ -d postgres -c "ALTER SYSTEM SET wal_recycle = off" -c "SELECT pg_reload_conf()" >/dev/null
sleep 1
probe off rotate
psql_ -d postgres -c "ALTER SYSTEM RESET wal_recycle" -c "SELECT pg_reload_conf()" >/dev/null
psql_ -d postgres -c "DROP DATABASE wal_lab"
rm -rf "$W/pg_wal"
