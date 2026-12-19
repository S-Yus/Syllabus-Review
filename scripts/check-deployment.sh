#!/usr/bin/env bash
# 公開後の外形確認（読み取りのみ。書き込み・メール送信・ログインはしない）
#
#   scripts/check-deployment.sh sit.syllabus-review.com
#
# 限定公開（Caddyfile.preview）の確認には、テスト参加者用の利用者名・パスワードを環境変数で渡す（表示はしない）:
#   PREVIEW_USER=... PREVIEW_PASSWORD=... scripts/check-deployment.sh sit.syllabus-review.com
#
# ローカルで Caddy の内部 CA を使う場合のみ CHECK_INSECURE_TLS=1（証明書の検証を省く。本番では使わない）。
# 判定できない項目は SKIP。必要なのは bash・curl・sha256sum のみ。FAIL が 1 件でもあれば終了コード 1。
set -uo pipefail

host="${1:?使い方: scripts/check-deployment.sh <ドメイン>}"
base="https://${host}"
root="$(cd "$(dirname "$0")/.." && pwd)"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

curl_opts=(--silent --show-error --max-time 30 --proto =https,http)
[[ "${CHECK_INSECURE_TLS:-}" == "1" ]] && curl_opts+=(--insecure)
auth_opts=()
gated=0
if [[ -n "${PREVIEW_USER:-}" && -n "${PREVIEW_PASSWORD:-}" ]]; then
  gated=1
  # パスワードをコマンドライン（ps で見える）に置かない
  cred="${PREVIEW_USER}:${PREVIEW_PASSWORD}"
  cred="${cred//\\/\\\\}"
  cred="${cred//\"/\\\"}"
  printf 'user = "%s"\n' "$cred" > "$tmp/auth.conf"
  unset cred
  chmod 600 "$tmp/auth.conf"
  auth_opts=(--config "$tmp/auth.conf")
fi

fails=0
pass() { printf 'PASS  %s\n' "$1"; }
fail() { printf 'FAIL  %s\n' "$1"; fails=$((fails + 1)); }
skip() { printf 'SKIP  %s\n' "$1"; }

status() { curl "${curl_opts[@]}" -o /dev/null -w '%{http_code}' "$@" 2>/dev/null; }
header() { grep -i "^$1:" "$2" | head -1 | cut -d: -f2- | tr -d '\r' | sed 's/^ *//'; }

# 1. HTTPS と証明書（--insecure なしで接続できれば、証明書は有効でホスト名が一致している）
if [[ "${CHECK_INSECURE_TLS:-}" == "1" ]]; then
  skip "証明書の検証（CHECK_INSECURE_TLS=1）"
elif curl "${curl_opts[@]}" -o /dev/null "$base/api/health" 2>"$tmp/tls.err"; then
  pass "HTTPS で接続でき、証明書が有効"
else
  fail "HTTPS の接続または証明書: $(head -c 200 "$tmp/tls.err")"
fi

# 2. HTTP は HTTPS へ転送
code="$(curl "${curl_opts[@]}" -o /dev/null -w '%{http_code} %{redirect_url}' "http://${host}/" 2>/dev/null)"
if [[ "$code" == 30[178]" https://${host}/"* ]]; then pass "HTTP → HTTPS の転送（$code）"; else fail "HTTP → HTTPS の転送（$code）"; fi

# 3. ヘルスチェック
body="$(curl "${curl_opts[@]}" "$base/api/health" 2>/dev/null)"
if [[ "$body" == *'"status":"ok"'* ]]; then pass "/api/health が ok"; else fail "/api/health: ${body:0:200}"; fi

# 4. 限定公開の入口
code="$(status "$base/")"
if [[ "$gated" == "1" ]]; then
  if [[ "$code" == "401" ]]; then pass "認証なしではトップページに入れない（401）"; else fail "限定公開のはずがトップページが $code"; fi
  code="$(status "${auth_opts[@]}" "$base/")"
  if [[ "$code" == "200" ]]; then pass "テスト参加者の認証でトップページに入れる"; else fail "テスト参加者の認証でトップページが $code"; fi
  code="$(curl "${curl_opts[@]}" -o /dev/null -w '%{http_code}' -u "wrong:wrong" "$base/" 2>/dev/null)"
  if [[ "$code" == "401" ]]; then pass "誤ったパスワードは 401"; else fail "誤ったパスワードで $code"; fi
else
  if [[ "$code" == "401" ]]; then
    skip "限定公開中（401）。PREVIEW_USER・PREVIEW_PASSWORD を渡すと残りの項目も確認する"
  elif [[ "$code" == "200" ]]; then
    pass "トップページ（200。入口の制限なし＝本公開の設定）"
  else
    fail "トップページが $code"
  fi
fi

# 5. セキュリティヘッダ
curl "${curl_opts[@]}" "${auth_opts[@]}" -D "$tmp/h" -o /dev/null "$base/" 2>/dev/null
if grep -qi '^HTTP/[0-9.]* 200' "$tmp/h"; then
  csp="$(header content-security-policy "$tmp/h")"
  [[ "$csp" == *"default-src 'self'"* && "$csp" == *"frame-ancestors 'none'"* && "$csp" == *"object-src 'none'"* ]] \
    && pass "Content-Security-Policy" || fail "Content-Security-Policy: ${csp:0:120}"
  [[ "$(header strict-transport-security "$tmp/h")" == *"max-age=63072000"* ]] && pass "Strict-Transport-Security" || fail "Strict-Transport-Security"
  [[ "$(header x-frame-options "$tmp/h")" == "DENY" ]] && pass "X-Frame-Options: DENY" || fail "X-Frame-Options"
  [[ "$(header referrer-policy "$tmp/h")" == "no-referrer" ]] && pass "Referrer-Policy: no-referrer" || fail "Referrer-Policy"
  [[ "$(header x-robots-tag "$tmp/h")" == *"noindex"* ]] && pass "X-Robots-Tag: noindex" || fail "X-Robots-Tag"
  [[ "$(header cache-control "$tmp/h")" == *"no-store"* ]] && pass "Cache-Control: no-store" || fail "Cache-Control"
  [[ -z "$(header x-powered-by "$tmp/h")" ]] && pass "X-Powered-By なし" || fail "X-Powered-By が出ている"
  if grep -qi '^set-cookie:' "$tmp/h"; then fail "未ログインのトップページで Cookie が設定された"; else pass "未ログインでは Cookie を設定しない"; fi
else
  skip "セキュリティヘッダ（トップページに入れない）"
fi

# 6. robots.txt（検索エンジンに載せない）
body="$(curl "${curl_opts[@]}" "$base/robots.txt" 2>/dev/null)"
if [[ "$body" == *"Disallow: /"* ]]; then pass "robots.txt: Disallow: /"; else fail "robots.txt"; fi

# 7. 証明鍵が設定ファイルの SHA-256 と一致（限定公開でも入口の制限なしで取得できる）
cfg="$root/config/anon-credentials.json"
if command -v sha256sum >/dev/null && [[ -f "$cfg" ]]; then
  for kind in wasm zkey; do
    # node がなくても読めるよう、"キー": "値" の行から取り出す（設定ファイルは 1 行 1 項目）
    path="$(sed -n "s/^ *\"${kind}Path\": *\"\([^\"]*\)\".*/\1/p" "$cfg" | head -1)"
    want="$(sed -n "s/^ *\"${kind}Sha256\": *\"\([0-9a-f]\{64\}\)\".*/\1/p" "$cfg" | head -1)"
    if [[ -z "$path" || -z "$want" ]]; then skip "証明鍵 $kind（設定ファイルを読めない）"; continue; fi
    got="$(curl "${curl_opts[@]}" "$base$path" 2>/dev/null | sha256sum | cut -d' ' -f1)"
    [[ "$got" == "$want" ]] && pass "証明鍵 $path の SHA-256" || fail "証明鍵 $path の SHA-256 が一致しない"
  done
else
  skip "証明鍵の SHA-256（sha256sum または設定ファイルがない）"
fi

# 8. 別のオリジンからの更新要求を拒否
code="$(curl "${curl_opts[@]}" "${auth_opts[@]}" -o /dev/null -w '%{http_code}' -X POST \
  -H 'Origin: https://attacker.invalid' -H 'Content-Type: application/json' --data '{}' "$base/api/auth/logout" 2>/dev/null)"
if [[ "$code" == "403" ]]; then pass "別オリジンからの POST は 403"
elif [[ "$code" == "401" && "$gated" == "0" ]]; then skip "別オリジンの確認（限定公開の入口で 401）"
else fail "別オリジンからの POST が $code"; fi

# 9. 学生機能の状態（形式が未確認なら無効が正しい）
body="$(curl "${curl_opts[@]}" "${auth_opts[@]}" "$base/api/session" 2>/dev/null)"
if [[ "$body" == *'"studentFeaturesEnabled":true'* ]]; then
  printf 'INFO  学生機能：有効（学生用アドレスの形式が設定されている）\n'
elif [[ "$body" == *'"studentFeaturesEnabled":false'* ]]; then
  printf 'INFO  学生機能：無効（STUDENT_EMAIL_LOCAL_PART_PATTERN が未設定。認証・投稿はできない）\n'
else
  skip "学生機能の状態（/api/session を読めない）"
fi

echo
if [[ "$fails" -eq 0 ]]; then echo "結果: FAIL なし"; else echo "結果: FAIL ${fails} 件"; exit 1; fi
