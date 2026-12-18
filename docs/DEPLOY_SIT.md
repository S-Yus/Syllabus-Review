# DEPLOY_SIT：sit.syllabus-review.com の公開手順

芝浦工業大学向けの版を `https://sit.syllabus-review.com` で公開するための手順です。共通の手順は DEPLOYMENT.md にあります。
本書では、このドメインで公開するときの値と順序、公開前に行うテストをまとめます。

> **実際のサーバー契約・DNS 設定・メール送信サービスとの契約・送信・本公開は、運営者が行います。**
> このリポジトリの作業では、どれも実行していません。

## 0. 進め方（2 段階）

| 段階 | 入口 | 目的 | 終わる条件 |
|---|---|---|---|
| 1. 限定公開（クローズドテスト） | パスワード（HTTP Basic 認証）で制限。検索エンジンにも載せない | 実ドメインでしかできないテスト（§5）を行う | §5 がすべて合格し、§6 の条件を満たす |
| 2. 本公開 | 制限なし | 学生に案内する | — |

**テストを公開の後にしてよいか**：実ドメインでしか確かめられないテスト（証明書、実メールの送達、パスキー、スマートフォン実機）は、
デプロイした後に行うしかありません。ただし、**学生に案内する「本公開」はテストの後**にしてください。
限定公開の間にテストを済ませてから入口を開く、という順序です。
自動テスト（Vitest 351 件、E2E 8 件、Docker のビルド、依存関係の監査）は済んでおり、CI でも成功しています。

## 1. 運営者が用意・決定するもの

| 項目 | 内容 | 決まっていない場合 |
|---|---|---|
| サーバー | Docker Engine と Compose v2 が動く Linux。2 vCPU・4GB 以上。80・443 番を開け、22 番は送信元を限定する | デプロイできない |
| DNS | §2 のレコード | 証明書を取得できない |
| 送信メールサービス | SMTP（認証あり、465 番または 587 番の STARTTLS）か Resend。送信記録の保管期間と、運営者がそれを閲覧できるかを確認する | 認証メールを送れない |
| **学生用メールアドレスの形式** | **決定済み**：`^[a-z]{2}[0-9]{5}$`（学術情報センターの公式資料の「学生」の形式。D-27）。雛形に設定済み。卒業生も認証できることと、大学院へ進学した人が 2 つのアドレスを持つことは、形式では防げない（AUTH-01） | — |
| 運営者の連絡先 | 公開ページに表示する（`OPERATOR_CONTACT`） | 問い合わせ先のページが空になる |
| 科目マスタ | 許可された方法で作った CSV（シラバスを無断で大量にスクレイピングしない） | 講義が表示されない |
| デプロイするブランチ | 現在の実装は `claude/zealous-cray-r3pplr` にある。main へのマージは運営者の判断 | — |

学生用アドレスの形式を推測で設定してはいけません。自分のアドレスの形式だけを根拠にすると、他の学年や大学院の学生を拒否したり、
職員のアドレスを受け付けたりするおそれがあります。

## 2. DNS

| 名前 | 種類 | 値 | 備考 |
|---|---|---|---|
| `sit.syllabus-review.com` | A | サーバーの IPv4 | 必須 |
| `sit.syllabus-review.com` | AAAA | サーバーの IPv6 | IPv6 で待ち受ける場合のみ。待ち受けないなら作らない（証明書の取得に失敗する） |
| `syllabus-review.com` | CAA | `0 issue "letsencrypt.org"` | 推奨。Caddy が ZeroSSL も使う設定なら `0 issue "sectigo.com"` も加える |
| 送信元ドメイン | TXT など | SPF・DKIM・DMARC | 送信サービスの指示どおりに設定する。送信元は既定で `no-reply@sit.syllabus-review.com` |
| `syllabus-review.com` | TXT | `v=spf1 -all` と `_dmarc` に `v=DMARC1; p=reject` | 推奨。ルートドメインからメールを送らない場合に、なりすましを防ぐ |

ルートドメイン（`syllabus-review.com`）には、当面何も公開しなくて構いません。

## 3. サーバーでの作業

```bash
git clone https://github.com/S-Yus/Syllabus-Review.git sit-reviews
```

```bash
cd sit-reviews && git checkout claude/zealous-cray-r3pplr
```

### 3.1 セットアップスクリプト（推奨）

```bash
scripts/server-setup.sh
```

スクリプトが行うこと：

- 前提を確認する。
- `.env.production` を作る。秘密鍵と DB・Redis のパスワードはサーバー上で生成し、画面には出しません。
- 運営者の連絡先、メール送信サービス、限定公開の利用者名とパスワードを尋ねます（パスワードは表示しません）。
- DNS を確認し、ビルドして起動し、ヘルスチェックをします。
- 最後に、次の手順（管理者の作成・外形確認・送信試験）を表示します。

`.env.production` が既にあれば作り直さず、起動だけを行います。

### 3.2 手作業で行う場合

```bash
cp deploy/env.production.sit.example .env.production && chmod 600 .env.production
```

`.env.production` の `<...>` をすべて埋めます。

- **秘密鍵 8 つ**：DEPLOYMENT.md §3 のコマンドで新しく生成します。開発環境の値は流用しません。
- **Postgres・Redis のパスワード**：`openssl rand -hex 24` で生成します。`DATABASE_URL`・`REDIS_URL` にも同じ値を入れます。
- **SMTP**：`SMTP_HOST`・`SMTP_PORT`・`SMTP_SECURE`・`SMTP_USER`・`SMTP_PASSWORD` に、送信サービスの値を入れます。
  587 番を使う場合は `SMTP_SECURE=false` にします。この場合も、認証情報があれば STARTTLS が必須になります。
  暗号化されていない接続では、認証情報を送りません。
- **限定公開のパスワード**：次のコマンドを実行すると、パスワードの入力を求められます（`--plaintext` は使わず、シェルの履歴に残さない）。
  表示されたハッシュを `PREVIEW_PASSWORD_HASH='...'` に、**シングルクォートで囲んで**書きます。

```bash
docker run --rm -it caddy:2-alpine caddy hash-password
```

起動します。

```bash
docker compose --env-file .env.production up -d --build
```

管理者を作ります。表示される登録トークンを使い、`https://sit.syllabus-review.com/admin/enroll` でパスキーを登録します。

```bash
docker compose --env-file .env.production run --rm worker node --import tsx scripts/admin-create.ts admin1 "管理者1"
```

科目マスタを取り込みます（DEPLOYMENT.md §5）。

## 4. 公開後の外形確認

手元の PC から実行します（読み取りのみ）。Node.js があれば、証明鍵の SHA-256 も確認します。

```bash
scripts/check-deployment.sh sit.syllabus-review.com
```

テスト参加者用の利用者名とパスワードを渡すと、入口の内側（セキュリティヘッダ、別オリジンからの要求の拒否、学生機能の状態）も確認します。

```bash
PREVIEW_USER=<利用者名> PREVIEW_PASSWORD=<パスワード> scripts/check-deployment.sh sit.syllabus-review.com
```

合格の基準は、`FAIL` が 0 件であることです。雛形どおりなら「学生機能：有効」と表示されます。

## 5. 限定公開の間に行うテスト

| # | テスト | 方法 | 合格基準 | 学生用アドレスの形式 |
|---|---|---|---|---|
| 1 | 証明書・ヘッダ | §4 のスクリプト | FAIL 0 件 | 不要 |
| 2 | メールの送達 | 下の「送信試験」 | 受信箱に 1 分以内に届く（迷惑メールに入らない）。ヘッダの `Authentication-Results` で SPF・DKIM・DMARC が pass | 不要 |
| 3 | 管理者のパスキー | 管理者の登録とログイン。2 人目の管理者の登録、無効化 | 登録・ログインでき、登録トークンは使用済みになる | 不要 |
| 4 | 認証メール | 運営者自身の学生アドレスで OTP を受け取り、ログインする | 届いたコードでログインできる。学生形式でない大学アドレスは拒否される | **必要** |
| 5 | スマートフォン実機での投稿 | iPhone・Android の実機で、モバイル回線を使って初回の投稿をする | 証明の作成を含めて実用的な時間（目安 30 秒以内）で終わる。所要時間を記録する | **必要** |
| 6 | 投稿権の移行 | 設定画面で書き出し、別の端末で読み込んで投稿する | 読み込んだ端末から投稿できる。同じ講義への 2 回目は拒否される | **必要** |
| 7 | 日次処理 | 翌日、管理画面「システム」の最終実行結果を見る | 保持期間処理・発行記録の一括反映・挿入順の除去が成功 | 不要 |
| 8 | バックアップと復元 | DEPLOYMENT.md・OPERATIONS.md の手順でダンプを取り、別の環境に復元する | 復元した環境で閲覧できる | 不要 |
| 9 | ログ | `docker compose --env-file .env.production logs` | メールアドレス・IP・OTP・Cookie・パスワードが出ていない | 不要 |

**送信試験**：認証メールで試す前に、メールの送達だけを確かめます。認証コードを含まない試験メールを
**運営者自身のアドレスに** 1 通だけ送ります。worker は外部へ通信できないため、外部へ出られる `mailtest` サービス（常駐しない）で実行します。

```bash
docker compose --env-file .env.production --profile ops run --rm mailtest <自分のアドレス> --send
```

宛先や送信サービスの応答は表示されず、成否と誤りの種類（`EAUTH`：認証の失敗、`ETLS`：TLS の失敗、`ESOCKET`：接続できない など）だけが表示されます。

## 6. 本公開への切り替え

条件：

- §5 がすべて合格した。学生用アドレスの形式が未確認なら、4〜6 ができないため本公開しない。
- RELEASE_CHECKLIST.md の全項目を完了した。とくに次の項目。
  - 利用規約・プライバシーポリシーを確定し、草案の表示を外した（発行記録の保存と、投稿の受付期間を含める）。
  - 講義データの利用許諾を得た。
  - メール送信サービスのログ保管期間を確認した。
- PRODUCTION_READINESS.md の判定を更新した。

切り替えの手順：

1. `.env.production` から `CADDYFILE`・`PREVIEW_USER`・`PREVIEW_PASSWORD_HASH` の 3 行を消す。
2. Caddy を作り直す。
3. §4 のスクリプトを利用者名なしで実行し、「トップページ（200）」と FAIL 0 件を確認する。

```bash
docker compose --env-file .env.production up -d caddy
```

## 7. 注意

- **名称**：`sit` は大学の略称です。サイトは全ページで「非公式」と表示していますが、大学の公式サービスと誤認されないかは運営者が判断してください
  （RELEASE_CHECKLIST A）。大学のロゴは使いません。
- **他大学に広げる場合**：大学ごとにサブドメインを分け、それぞれ別の環境（DB・Redis・秘密鍵）で動かします。Cookie は `__Host-` 接頭辞のため、
  サブドメイン間で共有されません。
- **限定公開の入口**：限定公開の入口は、テスト参加者を絞るためのものです。匿名性やセキュリティを守る仕組みではありません。パスワードは、テスト参加者にだけ安全な経路で渡します。
  静的ファイル・証明鍵・`/robots.txt`・`/api/health` は入口の外にあります（公開しても差し支えないもの）。
  パスワードを未設定のまま `Caddyfile.preview` を使うと、全員が 401 になります（制限なしで公開されることはない）。
