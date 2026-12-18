# ARCHITECTURE

## 全体構成

```
利用者ブラウザ
   │ HTTPS（HSTS）
   ▼
Caddy（TLS 終端・80→443・アクセスログなし・本文 64KB 上限・XFF を接続元で上書き）
   │ edge ネットワーク
   ▼
app：Next.js standalone（非 root・読み取り専用 FS）
   │  ├─ src/proxy.ts：リクエストごとの CSP nonce とセキュリティヘッダ
   │  ├─ 画面（React Server Components + クライアントコンポーネント）
   │  └─ /api/*：apiHandler（Origin・CSRF・本文サイズ・JSON 限定・認可・エラー整形・構造化ログ）
   │ backend ネットワーク（internal：外向き通信不可）
   ├──► PostgreSQL 17（永続データ。個人識別子を持たない）
   └──► Redis 7（揮発データのみ。永続化なし・全キー TTL・パスワード必須）
worker：週次統計スナップショット・日次保持期間処理（Redis ロックで多重実行防止）
migrate：起動時に 1 回 prisma migrate deploy
```

外部へ出る通信は app から送信メールサービス（SMTP または API）への接続だけです。
DB と Redis はホストにも外部にも公開しません。

## 層構造（src/）

| ディレクトリ | 役割 |
|---|---|
| `app/(site)/` | 学生向け画面（トップ・認証・検索・科目詳細・投稿・投稿管理・設定・法的ページ） |
| `app/admin/` | 管理画面（`login`・`enroll` と、認証必須の `(console)`） |
| `app/api/` | API ルート。業務処理は持たず、`server/services` を呼ぶだけ |
| `features/` | ドメインロジック（`reviews` スキーマ・ラベル、`scoring` 検知器・方針、`statistics` 集計・プライバシー、各 UI） |
| `server/http` | `apiHandler`：共通の検証・認可・ログ・エラー処理 |
| `server/services` | ユースケース（認証・セッション・レビュー・通報・審査・統計・権利者依頼・管理者認証） |
| `server/repositories` | Prisma のクエリ |
| `server/redis` | 接続（フェイルクローズ）・キー定義（全キー TTL）・レート制限 |
| `server/import` | CSV 取り込み（検証・差分・適用・ロールバック） |
| `server/jobs` | 定期処理（保持期間・スケジュール判定） |
| `lib/config` | 環境変数の検証（不足・短すぎる鍵・開発用の値・鍵の重複で起動拒否） |
| `lib/crypto` | 用途ラベル付き HMAC・乱数トークン・定数時間比較 |
| `config/*.json` | スコアリング閾値・レート制限・NG 語辞書（バージョン付き） |

## 主要なデータフロー

### 認証（学生）
1. `POST /api/auth/request-otp`：アドレスを厳密検証 → レート制限（アドレス・IP はローテーション鍵の HMAC でのみ識別）→
   8 桁 OTP を生成し、HMAC を Redis に 5 分保存 → メール送信（送信失敗時はチャレンジを削除）。
2. `POST /api/auth/verify-otp`：Lua で試行回数を先に加算し（上限 5）、照合後に CAS で 1 回だけ消費 →
   256bit の Opaque トークンを Cookie に、Redis にはトークンの HMAC をキーとしてセッションを保存。
   セッションには「学生形式か」「匿名シークレット」「CSRF トークン」「GPA 帯」だけを入れ、メール由来の値は入れない。

### レビュー投稿
1. `POST /api/reviews/form-session`：入力時間計測用の揮発的フォーム ID（Redis・2 時間）。
2. `POST /api/reviews`：スキーマ検証（明確な矛盾は 422）→ 開講クラスの受付可否 →
   匿名の投稿権の証明（Semaphore v4。scope = 開講クラス、message = フォーム ID）を検証し、その nullifier で重複確認（D-26）→
   検知器 → 公開方針（品質スコア）→ 1 トランザクションで「レビュー」「nullifier（学期の受付終了の翌日まで）」「管理用シークレットの HMAC」を保存。
   nullifier の表はレビュー ID を持たないため、DB から両者を結び付けられない。
   投稿権は端末で作り、初回の投稿の前に `POST /api/credentials/register` で学期のグループに登録する（1 アドレス 1 学期 2 回まで）。
   証明は端末の Web Worker で作る（`GET /api/credentials/groups/{term}` で全構成員を取得し、自分の位置をサーバーに尋ねない）。
3. 応答で一度だけ管理用シークレットを返す。編集・削除・状態確認はこのシークレットのみで行う。

### 統計
- worker が週 1 回（月曜 04:00 JST 以降）スナップショットを作成。内部層（INTERNAL）と公開層（PUBLIC）を分けて保存し、
  API は公開層のみ返す。公開層の生成時にプライバシー基準（10 件・セル 5 件・補完的抑制・件数区間）を適用する。
- 新規投稿のたびには再計算しない（差分から個別の回答を推定されないため）。新規投稿は次回の週次スナップショットで反映する。
- 削除・非公開は、直前のスナップショットの構成員から対象を除いて**直ちに**再計算する（削除の権利を優先。除外されるのは本人が削除した、または運営者が非公開にした回答のみ）。
  Phase 2 以降、このとき GPA 帯別・成績分布は変更が 5 件たまるまで保留する（docs/ARCHITECTURE_V2.md）。

### 管理者
- CLI（サーバー上）で管理者と 1 時間有効の登録トークンを発行 → `/admin/enroll` でパスキー登録 → 以後パスキーでログイン。
- 管理者セッションは学生セッションと別 Cookie・別 HMAC 鍵・8 時間。全操作を監査ログ（理由コード付き）に記録。

## 設定と起動時検証

`src/lib/config/env.ts` が起動時に環境変数を検証します。本番では以下の場合に起動を拒否します。
- 秘密鍵の未設定・32 バイト未満・既知の開発用の値・用途間の値の重複
- `APP_ORIGIN` が https でない（ループバックの動作確認を除く）、`ADMIN_AUTH_CONFIG.origin` が `APP_ORIGIN` と不一致
- 学生用パターンが `^...$` 形式でない 等

## テスト構成

`tests/unit`（純粋関数）・`tests/integration`（実 Postgres・実 Redis でルートハンドラを直接呼ぶ）・
`tests/security`（ヘッダ・HTTP 制約・スキーマに個人識別子の列がないこと・Redis キー/ログに秘密が出ないこと）・
`tests/e2e`（本番ビルド＋ローカル SMTP シンク＋仮想 WebAuthn 認証器）。詳細は TEST_REPORT.md。
