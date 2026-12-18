# DEPLOYMENT

> **実際の公開・メール送信・ドメイン設定・外部サービス契約は、運営者が必要な資格情報と許可を得てから行ってください。**
> 公開前に RELEASE_CHECKLIST.md の全項目を完了させてください。
> `sit.syllabus-review.com` で公開する場合は、DEPLOY_SIT.md（値を埋めた雛形・限定公開・公開後のテスト）から始めてください。

## 構成（単一ホスト・Docker Compose）

| サービス | イメージ | 公開 | 備考 |
|---|---|---|---|
| caddy | `caddy:2-alpine` | 80, 443（TCP/UDP） | TLS 自動取得、アクセスログなし |
| app | `sit-review-app`（Dockerfile `--target app`） | なし（edge・backend） | Next.js standalone、非 root、読み取り専用 FS、768MB |
| worker | `sit-review-tools`（`--target tools`） | なし（backend のみ） | 定期処理 |
| migrate | `sit-review-tools` | なし（backend のみ） | 起動時に 1 回 `prisma migrate deploy` |
| postgres | `postgres:17-alpine` | なし（backend のみ） | エラー時の SQL 文をログに出さない |
| redis | `redis:7-alpine` | なし（backend のみ） | 永続化なし、パスワード必須、上限 256MB・noeviction |

`backend` ネットワークは `internal: true`（外部へ通信できない）。外部に出るのは app から送信メールサービスへの通信のみです。

推奨スペック：2 vCPU・4GB メモリ以上（負荷試験は 4 vCPU で 50 同時利用者に p95 277ms。TEST_REPORT.md 参照）。

## 1. 事前準備（運営者が行う）

1. ドメインを用意し、A/AAAA レコードをサーバーに向ける（大学のドメインやロゴは使わない）。
2. 送信メールサービスと契約し、SPF・DKIM・DMARC を設定する（SMTP または `MAIL_PROVIDER=resend`）。
3. **学生用メールアドレスの形式を大学の公式資料で確認する。** 確認できない場合は `STUDENT_EMAIL_LOCAL_PART_PATTERN` を空にし、
   学生機能は無効のまま運用する（推測した形式を設定しない）。
4. 利用規約・プライバシーポリシー・ガイドラインを法務の観点で確認し、運営者の連絡先を決める。

## 2. サーバーの準備

Docker Engine と Compose v2 をインストールし、ファイアウォールで 22（管理用・送信元を限定）・80・443 以外を閉じます。

```bash
git clone <このリポジトリ> sit-reviews && cd sit-reviews
```

## 3. `.env.production` の作成（Git にコミットしない）

`.env.example` を元に作成し、`chmod 600` にします。compose の変数展開にも同じファイルを使います。

```bash
cp .env.example .env.production && chmod 600 .env.production
```

秘密鍵を生成し、出力を `.env.production` に貼り付けます。

```bash
docker run --rm node:22-bookworm-slim node -e 'for (const n of ["OTP_HMAC_SECRET","EMAIL_RATE_LIMIT_SECRET","IP_RATE_LIMIT_SECRET","SESSION_HMAC_SECRET","ISSUANCE_TAG_SECRET","REVIEW_RECEIPT_SECRET","REPORT_NULLIFIER_SECRET","ADMIN_SESSION_SECRET"]) console.log(n+"="+require("crypto").randomBytes(32).toString("base64url"))'
```

本番で追加・変更する項目：

```ini
NODE_ENV=production
SITE_DOMAIN=reviews.example.org
APP_ORIGIN=https://reviews.example.org
ADMIN_AUTH_CONFIG={"rpId":"reviews.example.org","rpName":"履修コンパス 管理","origin":"https://reviews.example.org"}

POSTGRES_USER=sit
POSTGRES_PASSWORD=<openssl rand -hex 24 の出力>
POSTGRES_DB=sit_reviews
DATABASE_URL=postgresql://sit:<同じパスワード>@postgres:5432/sit_reviews

REDIS_PASSWORD=<openssl rand -hex 24 の出力>
REDIS_URL=redis://:<同じパスワード>@redis:6379/0

STUDENT_EMAIL_LOCAL_PART_PATTERN=        # 公式に確認できた場合のみ設定
REQUIRE_STUDENT_PATTERN_IN_PRODUCTION=true

MAIL_PROVIDER=smtp
MAIL_FROM_ADDRESS=no-reply@reviews.example.org
SMTP_HOST=<送信サービス>
SMTP_PORT=465
SMTP_SECURE=true
SMTP_USER=<送信サービスの SMTP 利用者名>
SMTP_PASSWORD=<送信サービスの SMTP パスワード>

OPERATOR_CONTACT=<運営者の連絡先>
```

`TRUST_PROXY_HEADERS` は compose で `true` に固定されます（Caddy の背後でのみ有効）。
SMTP の認証情報は両方設定するか、両方空にします。587 番（`SMTP_SECURE=false`）でも、認証情報があれば STARTTLS を必須にします。

## 4. 起動

```bash
docker compose --env-file .env.production up -d --build
```

確認：

```bash
docker compose --env-file .env.production ps
```

```bash
curl -s https://reviews.example.org/api/health
```

証明書・転送・セキュリティヘッダ・証明鍵などは、手元から `scripts/check-deployment.sh <ドメイン>` でまとめて確認できます（DEPLOY_SIT.md §4）。

起動時に環境変数の検証に失敗すると app は起動せず、ログに問題点（値は出さない）が表示されます。

```bash
docker compose --env-file .env.production logs app
```

## 5. 初期データ

科目マスタは、大学が公開している情報を**運営者が手作業または許可された方法で**作成した CSV から取り込みます
（シラバスの無断大量スクレイピングはしない）。形式は `prisma/seed-data/courses.sample.csv`（架空データ）を参照してください。

```bash
docker compose --env-file .env.production run --rm -v "$PWD/data:/data:ro" worker node --import tsx scripts/import-courses.ts /data/courses.csv
```

差分を確認してから `--apply` を付けて再実行します。本番に `pnpm db:seed`（架空データ）は実行できません（拒否されます）。

## 6. 管理者の作成

```bash
docker compose --env-file .env.production run --rm worker node --import tsx scripts/admin-create.ts admin1 "管理者1"
```

表示された登録トークン（1 時間有効・1 回限り）を使い、`https://<ドメイン>/admin/enroll` でパスキーを登録します。
トークンはチャット・メール等に貼らず、登録する本人に安全な経路で渡してください。

## 7. 更新

```bash
git pull
```

```bash
docker compose --env-file .env.production up -d --build
```

migrate サービスが新しいマイグレーションを適用してから app が起動します。

## 動作確認済みの範囲

このリポジトリの開発環境で、`SITE_DOMAIN=localhost`（Caddy 内部 CA）を用いて本構成を起動し、以下を確認しました（2026-12-07）。
- 全サービスの起動・ヘルスチェック、migrate の適用、worker の初回ジョブ実行
- HTTPS 経由のセキュリティヘッダ（CSP・HSTS 等）、HTTP→HTTPS の 308 リダイレクト
- 別 Origin からの更新要求の拒否（403）、Redis 停止時のフェイルクローズ（503）と自動復旧
- Redis のパスワード必須・永続化なし、worker から外部へ通信できないこと、コンテナが非 root で動くこと
- 全コンテナのログにメールアドレス・IP・8 桁の数字が含まれないこと

実ドメインでの TLS 証明書取得と実メール送信は未確認です（資格情報がないため）。
