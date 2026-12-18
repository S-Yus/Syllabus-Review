# SECURITY

脆弱性を見つけた場合は、公開の Issue ではなく `/legal/contact` の運営者連絡先へ非公開で連絡してください。

## 暗号鍵

用途ごとに独立した鍵を使い、使い回しません（起動時に値の重複を検出して拒否）。

| 環境変数 | 用途 |
|---|---|
| `OTP_HMAC_SECRET` | OTP の HMAC |
| `EMAIL_RATE_LIMIT_SECRET` | レート制限用のアドレス識別（さらに日次ローテーション鍵と組み合わせる） |
| `IP_RATE_LIMIT_SECRET` | レート制限用の IP 識別（同上） |
| `SESSION_HMAC_SECRET` | 学生セッショントークンの HMAC（Redis のキー） |
| `ISSUANCE_TAG_SECRET` | 学期ごとの発行記録のタグ `HMAC(鍵, 学期 ‖ 正規化メール)`（D-19・D-26）。旧 `REVIEW_NULLIFIER_SECRET` は廃止（重複投稿の判定は Semaphore の nullifier に置き換え） |
| `REVIEW_RECEIPT_SECRET` | 管理用シークレットの HMAC |
| `REPORT_NULLIFIER_SECRET` | 重複通報防止キー |
| `ADMIN_SESSION_SECRET` | 管理者セッショントークンの HMAC |

- 本番では、未設定・32 バイト未満・開発用やプレースホルダらしい値・用途間の重複があると起動を拒否します。
- HMAC は用途ラベルと長さ付きの入力で計算し、異なる用途の出力が衝突しないようにしています（`src/lib/crypto`）。
- 鍵は `pnpm secrets:generate`（`crypto.randomBytes(32)`）で生成し、`.env.production`（Git 管理外）にのみ置きます。
- **鍵の変更の影響**：`SESSION_HMAC_SECRET`・`ADMIN_SESSION_SECRET` を変えると全員ログアウト。`REVIEW_RECEIPT_SECRET` を変えると
  既存の管理用シークレットが使えなくなります（通常は変更しない）。`ISSUANCE_TAG_SECRET` の変更は、その学期に既に投稿権を受け取ったアドレスにもう一度受け取らせます（学期の途中では変えない）。

## 認証

### 学生
- 大学メールアドレスへの 8 桁 OTP（`crypto.randomInt`、先頭 0 を保持）、5 分有効、HMAC のみ Redis に保存。
- 1 チャレンジあたり最大 5 回。試行回数は照合前に Lua で原子的に加算し、成功は CAS で 1 回だけ。
- 再送は 60 秒後から。再送時は旧チャレンジを無効化。
- 本番ではテスト用固定 OTP・認証バイパス・管理者用万能 OTP は存在しません（コード上にその経路がありません）。
- ドメインは構文解析後に `ALLOWED_EMAIL_DOMAIN` と完全一致比較。サブアドレス（`+`）、非 ASCII、制御文字、連続ドットを拒否。
- 学生用ローカル部のパターンは**大学の公式資料で確認できたものだけ**を設定します。未設定の本番環境では学生機能（閲覧・投稿）を無効化します
  （`REQUIRE_STUDENT_PATTERN_IN_PRODUCTION=true`）。

### セッション
- Cookie `__Host-sit_session`：HttpOnly・Secure・SameSite=Lax・Path=/・Domain なし。中身は 256bit の Opaque トークンのみ。
- Redis のキーはトークンの HMAC。絶対期限 30 日、無操作 7 日、24 時間ごとにトークンを更新（旧トークンは 60 秒の猶予後に無効）。
- ログアウトで Redis から削除。

### 管理者
- パスキー（WebAuthn）のみ。常駐キー・ユーザー検証必須。パスワード・メール OTP によるログインはありません。
- 公開登録なし。サーバー上の CLI（`pnpm admin:create`）で 1 時間有効・1 回限りの登録トークンを発行します。
- Cookie `__Host-sit_admin`（学生とは別）、8 時間、別の HMAC 鍵。
- 全ての更新操作を `moderation_actions` に理由コード付きで記録します。

## HTTP

| 対策 | 内容 |
|---|---|
| CSP | `default-src 'self'`、スクリプトはリクエストごとの nonce + `strict-dynamic`、`object-src 'none'`、`base-uri 'none'`、`frame-ancestors 'none'`、`form-action 'self'`、`connect-src 'self'` |
| その他のヘッダ | HSTS（2 年・preload、https 時のみ）、`X-Content-Type-Options: nosniff`、`X-Frame-Options: DENY`、`Referrer-Policy: no-referrer`、`Permissions-Policy`（カメラ等を全て無効）、COOP・CORP `same-origin`、`X-Robots-Tag: noindex` |
| キャッシュ | 全応答 `Cache-Control: private, no-store` |
| 更新系 API | `Origin` が `APP_ORIGIN` と完全一致、`Content-Type: application/json` のみ、本文サイズ上限、セッション利用時は `X-CSRF-Token` |
| 秘密の受け渡し | 管理用シークレットは URL・クエリに載せず、本文でのみ送る（状態確認も POST） |
| エラー | 定型文のみ。スタックトレース・内部メッセージを返さない |
| 逆プロキシ | `TRUST_PROXY_HEADERS=true` は Caddy の背後でのみ。Caddy は受信した `X-Forwarded-For` を接続元で上書きする |

`tests/security/headers.test.ts`・`http.test.ts` で検証しています。

## レート制限（`config/rate-limits.json`）

| 対象 | 制限 |
|---|---|
| OTP 送信（アドレス） | 60 秒 1 回 / 15 分 3 回 / 24 時間 5 回 |
| OTP 送信（IP） | 15 分 20 回 |
| OTP 送信（全体） | 1 時間 300 回 |
| OTP 検証（IP） | 15 分 50 回（チャレンジごとに 5 回） |
| レビュー投稿（セッション） | 10 分 3 件 / 24 時間 20 件 |
| 編集 / 状態確認 | 1 時間 10 回 / 15 分 30 回 |
| 通報 | 24 時間 10 件 |
| 検索 | 1 分 120 回 |
| 権利者削除依頼（IP） | 24 時間 5 件 |
| 管理者ログイン（IP） | 15 分 30 回 |

Redis に接続できない場合はフェイルクローズ（503）します。

## ログ方針

許可リスト方式のロガーのみを使います（`src/server/logger.ts`）。`console.log` 等で要求・応答を出力しません。
詳細は PRIVACY.md の「ログ」を参照してください。

## 依存関係とビルド

- `pnpm-lock.yaml` で固定し、CI で `--frozen-lockfile`。CI で `pnpm audit --prod --audit-level high` を実行。
- Prisma CLI が間接的に依存する `effect` の ReDoS 勧告（GHSA-7589-6fvf-x4pw）は `pnpm.overrides` で修正版に固定済み。
- Docker イメージは非 root（`node` ユーザー）で実行し、アプリのファイルは root 所有（実行ユーザーから書き換え不可）。
- コンテナは読み取り専用ファイルシステム・`no-new-privileges`・全 capability 削除で実行します。

## 変更履歴

| 日付 | 内容 |
|---|---|
| 2026-12-07 | 初版（rate-limits `2026-12-07.1`、scoring `scoring-2026.12.0`） |
| 2026-12-07 | rate-limits `2026-12-07.2`：個人情報の通報による即時非表示にサイト全体で 1 時間 20 件の上限（`reportAutoHide`、ABUSE-04） |
