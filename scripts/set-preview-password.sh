#!/usr/bin/env bash
# 限定公開の入口のパスワードを変更する（サーバー上で、リポジトリの直下から実行する）
#
#   scripts/set-preview-password.sh
#
# パスワードは表示せず、標準入力で Caddy に渡してハッシュにする（コマンドライン引数・履歴に残さない）。
# .env.production の PREVIEW_PASSWORD_HASH だけを書き換え、Caddy を作り直す。
set -euo pipefail
umask 077

cd "$(dirname "$0")/.."
ENV_FILE=.env.production
die() { echo "エラー: $*" >&2; exit 1; }

[[ -f "$ENV_FILE" ]] || die "$ENV_FILE がありません。リポジトリの直下で実行してください"
grep -q '^CADDYFILE=Caddyfile.preview' "$ENV_FILE" || die "限定公開の設定（CADDYFILE=Caddyfile.preview）ではありません"

read -r -s -p "新しいパスワード（12 文字以上・表示されません）: " p1
echo
read -r -s -p "新しいパスワード（確認）: " p2
echo
[[ "$p1" == "$p2" ]] || die "パスワードが一致しません"
[[ ${#p1} -ge 12 ]] || die "パスワードは 12 文字以上にしてください"

hash="$(printf '%s' "$p1" | docker run --rm -i caddy:2-alpine caddy hash-password)"
unset p1 p2
[[ "$hash" == \$2* ]] || die "パスワードのハッシュを作れませんでした"

VAL="'$hash'" awk 'BEGIN { v = ENVIRON["VAL"]; found = 0 }
  index($0, "PREVIEW_PASSWORD_HASH=") == 1 { print "PREVIEW_PASSWORD_HASH=" v; found = 1; next } { print }
  END { if (!found) print "PREVIEW_PASSWORD_HASH=" v }' "$ENV_FILE" > "$ENV_FILE.tmp"
mv "$ENV_FILE.tmp" "$ENV_FILE"
chmod 600 "$ENV_FILE"

docker compose --env-file "$ENV_FILE" up -d caddy
echo "変更しました。古いパスワードは使えなくなります。"
