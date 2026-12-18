#!/usr/bin/env bash
# 限定公開の初回セットアップ（サーバー上で、リポジトリの直下から実行する）
#
#   scripts/server-setup.sh                 # sit.syllabus-review.com
#   scripts/server-setup.sh --domain <名前>  # 別のドメイン（検証用）
#
# 行うこと：
#   1. 前提（Docker・Compose v2）の確認
#   2. .env.production の作成（既にあれば作らずに 3 へ進む）
#      - 秘密鍵・DB・Redis のパスワードはこのサーバーで生成する（画面・ログに出さない）
#      - 運営者の連絡先・メール送信サービス・限定公開の利用者名とパスワードを尋ねる（パスワードは表示しない）
#   3. DNS の確認、起動、ヘルスチェック、次の手順の表示
#
# 秘密の値はコマンドライン引数に置かない（ps に出ない）。.env.production は chmod 600。
set -euo pipefail
umask 077

cd "$(dirname "$0")/.."
ENV_FILE=.env.production
TEMPLATE=deploy/env.production.sit.example
DOMAIN=sit.syllabus-review.com
C=(docker compose --env-file "$ENV_FILE")

while [[ $# -gt 0 ]]; do
  case "$1" in
    --domain) DOMAIN="${2:?--domain にはドメインを指定してください}"; shift 2 ;;
    *) echo "不明な引数: $1" >&2; exit 2 ;;
  esac
done

die() { echo "エラー: $*" >&2; exit 1; }
step() { printf '\n== %s\n' "$1"; }

# ---------- 1. 前提 ----------
step "前提の確認"
command -v docker >/dev/null || die "Docker Engine がありません。https://docs.docker.com/engine/install/ の手順で入れてください"
docker compose version >/dev/null 2>&1 || die "Docker Compose v2 がありません（docker compose version が失敗）"
docker info >/dev/null 2>&1 || die "docker を実行できません（docker グループへの追加か sudo が必要）"
[[ -f "$TEMPLATE" ]] || die "$TEMPLATE がありません。リポジトリの直下で実行してください"
echo "OK"

rand() { head -c "$1" /dev/urandom | base64 | tr '+/' '-_' | tr -d '=\n'; }
randhex() { head -c "$1" /dev/urandom | od -An -tx1 | tr -d ' \n'; }

# KEY=VALUE の行を置き換える（値は ENVIRON 経由で渡し、シェル・sed の特殊文字の影響を受けない）
set_var() {
  KEY="$1" VAL="$2" awk 'BEGIN { k = ENVIRON["KEY"]; v = ENVIRON["VAL"]; found = 0 }
    index($0, k "=") == 1 { print k "=" v; found = 1; next } { print }
    END { if (!found) print k "=" v }' "$ENV_FILE" > "$ENV_FILE.tmp"
  mv "$ENV_FILE.tmp" "$ENV_FILE"
}
# 利用者が入力した値はシングルクォートで囲む（compose が $ を展開しないように）
quoted() {
  [[ "$1" != *"'"* && "$1" != *$'\n'* ]] || die "シングルクォート・改行を含む値は使えません"
  printf "'%s'" "$1"
}
ask() { # ask <変数名> <説明> [既定値]
  local __v
  read -r -p "$2${3:+ [$3]}: " __v
  __v="${__v:-${3:-}}"
  [[ -n "$__v" ]] || die "$2 は必須です"
  printf -v "$1" '%s' "$__v"
}
ask_secret() { # ask_secret <変数名> <説明>
  local __v
  read -r -s -p "$2: " __v
  echo
  [[ -n "$__v" ]] || die "$2 は必須です"
  printf -v "$1" '%s' "$__v"
}

# ---------- 2. .env.production ----------
if [[ -e "$ENV_FILE" ]]; then
  step ".env.production は既にあります（作り直さずに起動へ進む）"
else
  step ".env.production を作成"
  cp "$TEMPLATE" "$ENV_FILE"
  chmod 600 "$ENV_FILE"

  set_var SITE_DOMAIN "$DOMAIN"
  set_var APP_ORIGIN "https://$DOMAIN"
  set_var ADMIN_AUTH_CONFIG "{\"rpId\":\"$DOMAIN\",\"rpName\":\"履修コンパス 管理\",\"origin\":\"https://$DOMAIN\"}"

  for n in OTP_HMAC_SECRET EMAIL_RATE_LIMIT_SECRET IP_RATE_LIMIT_SECRET SESSION_HMAC_SECRET \
    ISSUANCE_TAG_SECRET REVIEW_RECEIPT_SECRET REPORT_NULLIFIER_SECRET ADMIN_SESSION_SECRET; do
    set_var "$n" "$(rand 32)"
  done
  pg="$(randhex 24)"
  rd="$(randhex 24)"
  set_var POSTGRES_PASSWORD "$pg"
  set_var DATABASE_URL "postgresql://sit:$pg@postgres:5432/sit_reviews"
  set_var REDIS_PASSWORD "$rd"
  set_var REDIS_URL "redis://:$rd@redis:6379/0"
  unset pg rd
  echo "秘密鍵と DB・Redis のパスワードを生成しました（表示しません）"

  echo
  echo "公開ページに表示する運営者の連絡先（メールアドレスやフォームの URL）"
  ask contact "運営者の連絡先"
  set_var OPERATOR_CONTACT "$(quoted "$contact")"

  echo
  echo "メール送信サービス（smtp：SMTP、resend：Resend の API）"
  ask provider "送信方式（smtp / resend）" "smtp"
  ask from "送信元アドレス" "no-reply@$DOMAIN"
  set_var MAIL_FROM_ADDRESS "$(quoted "$from")"
  case "$provider" in
    smtp)
      set_var MAIL_PROVIDER smtp
      ask host "SMTP ホスト"
      ask port "SMTP ポート（465 または 587）" "587"
      [[ "$port" =~ ^[0-9]+$ ]] || die "ポートは数字で入力してください"
      ask user "SMTP 利用者名"
      ask_secret pass "SMTP パスワード（表示されません）"
      set_var SMTP_HOST "$(quoted "$host")"
      set_var SMTP_PORT "$port"
      if [[ "$port" == "465" ]]; then set_var SMTP_SECURE true; else set_var SMTP_SECURE false; fi
      set_var SMTP_USER "$(quoted "$user")"
      set_var SMTP_PASSWORD "$(quoted "$pass")"
      unset pass
      ;;
    resend)
      set_var MAIL_PROVIDER resend
      set_var SMTP_HOST ""
      ask_secret key "Resend の API キー（表示されません）"
      set_var MAIL_API_KEY "$(quoted "$key")"
      unset key
      ;;
    *) die "送信方式は smtp か resend です" ;;
  esac

  echo
  echo "限定公開の入口（テスト参加者に伝える利用者名とパスワード。12 文字以上）"
  ask puser "利用者名" "tester"
  ask_secret p1 "パスワード（表示されません）"
  ask_secret p2 "パスワード（確認）"
  [[ "$p1" == "$p2" ]] || die "パスワードが一致しません"
  [[ ${#p1} -ge 12 ]] || die "パスワードは 12 文字以上にしてください"
  # 標準入力で渡す（コマンドライン引数に置かない）
  hash="$(printf '%s' "$p1" | docker run --rm -i caddy:2-alpine caddy hash-password)"
  unset p1 p2
  [[ "$hash" == \$2* ]] || die "パスワードのハッシュを作れませんでした"
  set_var CADDYFILE Caddyfile.preview
  set_var PREVIEW_USER "$(quoted "$puser")"
  set_var PREVIEW_PASSWORD_HASH "$(quoted "$hash")"

  grep -q '<' <(grep -v '^#' "$ENV_FILE") && die ".env.production に未入力の <...> が残っています"
  echo "作成しました：$ENV_FILE（chmod 600）"
fi

# ---------- 3. 起動 ----------
step "DNS の確認"
site="$(awk -F= '$1=="SITE_DOMAIN"{print $2}' "$ENV_FILE")"
resolved="$(getent ahosts "$site" 2>/dev/null | awk '{print $1}' | sort -u | tr '\n' ' ' || true)"
if [[ -z "$resolved" ]]; then
  echo "警告：$site が名前解決できません。DNS の A レコードを設定するまで証明書は取得できません"
  read -r -p "このまま起動しますか？ (y/N): " yn
  [[ "$yn" == "y" ]] || exit 1
else
  echo "$site → $resolved（このサーバーのアドレスであることを確認してください）"
fi

step "ビルドと起動（数分かかります）"
"${C[@]}" up -d --build

step "起動の確認"
for _ in $(seq 1 60); do
  state="$("${C[@]}" ps app --format '{{.Health}}' 2>/dev/null || true)"
  [[ "$state" == "healthy" ]] && break
  sleep 5
done
[[ "${state:-}" == "healthy" ]] || die "app が healthy になりません。'${C[*]} logs app' を確認してください"
"${C[@]}" ps --format '{{.Service}}: {{.Status}}'

cat <<EOF

== 次の手順（docs/DEPLOY_SIT.md）
1. 管理者を作る（表示される登録トークンで https://$site/admin/enroll からパスキーを登録）
   ${C[*]} run --rm worker node --import tsx scripts/admin-create.ts admin1 "管理者1"
2. 手元の PC から外形確認
   PREVIEW_USER=<利用者名> PREVIEW_PASSWORD=<パスワード> scripts/check-deployment.sh $site
3. 送信試験（自分のアドレスに 1 通）
   ${C[*]} --profile ops run --rm mailtest <自分のアドレス> --send
4. 科目マスタの取り込み（DEPLOYMENT.md §5）
EOF
