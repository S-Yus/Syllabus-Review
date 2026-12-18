# TEST_REPORT

すべて実測値です。測定日：2026-12-07。測定環境：Linux コンテナ（4 vCPU・16GiB）、Node.js 22.23.5、PostgreSQL 17、Redis 7。
アプリ・DB・Redis・負荷生成を同一マシンで実行しています。

## 1. 静的検査

| 項目 | 結果 |
|---|---|
| `pnpm typecheck`（tsc --noEmit、strict・noUncheckedIndexedAccess） | エラー 0 |
| `pnpm lint`（ESLint、next/core-web-vitals・typescript） | エラー 0・警告 0 |
| `pnpm build`（Next.js 本番ビルド） | 成功 |
| `pnpm audit --prod --audit-level high` | 既知の脆弱性 0（`effect` を修正版に固定後） |

## 2. 単体・結合・セキュリティテスト（Vitest）

`pnpm test:coverage` の結果：**22 ファイル・196 テスト すべて成功**（約 12 秒）。
結合・セキュリティテストは実際の PostgreSQL（`sit_reviews_test`）と Redis（DB 15）を使い、ルートハンドラを直接呼び出します。

| 種別 | ファイル | 主な検証内容 |
|---|---|---|
| unit | crypto | OTP が 8 桁で先頭 0 を保持、HMAC の用途分離、定数時間比較 |
| unit | email | ドメイン完全一致、類似ドメイン・全角・Punycode・サブアドレス・制御文字の拒否、学生パターン |
| unit | env | 鍵の未設定・短い鍵・開発用の値・用途間の重複・http の APP_ORIGIN・プライバシー閾値の引き下げで起動拒否 |
| unit | schema | 構造化項目の範囲、明確な矛盾の 422、評価配分（部分指定・合計 100）、自由記述 300 字 |
| unit | scoring / freshness / stats | 減点の上限、統計シグナル単独では減点しない、公開閾値 85/65、半減期 2 年、MAD/IQR、有効標本数 |
| unit | privacy / aggregate | 10 件未満の非表示、セル 5 件の統合区分、同質分布の統合、補完的抑制、件数区間、GPA で重み付けしない |
| unit | logger | 許可外のキー・アドレス・8 桁の数字・トークンを出力しない |
| unit | schedule / import-parse | 定期処理の実行判定、CSV の検証・重複・シラバス URL 制限 |
| integration | auth（13） | OTP 送信・検証、使用済みコードの再利用拒否、5 回でロック、並列の正解でも成功は 1 回だけ、期限切れ、形式不正は試行を消費しない、60 秒の再送制限（429 + Retry-After）、再送で旧コード無効化、送信失敗時は 502 でコードを残さない、学生形式でないアドレスは閲覧のみ、ログアウトでセッション破棄、Redis 停止時 503 |
| integration | otp-leading-zero | 先頭 0 の OTP を数値変換せずに照合できる |
| integration | reviews（14） | 投稿と管理用シークレット（DB にはハッシュのみ）、同一講義への 2 回目は 409、同時送信でも 1 件、同一フォーム・ノンスの再送は冪等、開講前は投稿不可、明確な矛盾は 422・個人情報を含む記述は拒否、記述は承認まで非公開、シークレット不一致と存在しない ID は同じ 403、別セッションからでもシークレットで管理可（セッションと投稿を結び付けない）、同時編集の一方は 409、成績を未定から確定に更新、削除で公開一覧と統計から直ちに除外、10 件未満は一覧を出さない、個別レビューに GPA 帯・成績・日付・品質スコアを含めない |
| integration | reports-admin（10） | 通報と重複通報 409、個人情報の通報で承認済み記述を審査待ちに戻す、権利者依頼（外部 URL を保存しない）、学生セッションで管理 API 不可、審査キューに個人情報・投稿者単位の情報なし、審査操作の監査ログ、管理 API の CSRF、投稿の緊急停止、シラバス URL 制限、無効化された管理者のセッションは直ちに失効 |
| integration | statistics（5） | 10 件未満は非表示、少数 GPA 帯と補完的抑制、公開 DTO に正確な件数・レビュー ID なし、全員同じ成績なら細かい分布を出さない、新規投稿は週次スナップショットまで反映しない |
| integration | import（5） | 差分計画・適用・冪等性、before/after 付き差分とロールバックでの復元、後続バッチがある場合の拒否、レビュー付き開講クラスの保護、検証エラーのあるファイルは適用不可 |
| security | headers | CSP（nonce）・HSTS・frame-ancestors 等のヘッダ |
| security | http | 別 Origin（欠落含む）403、CSRF トークン必須、JSON 以外 415、過大な本文 413、未知のフィールド 422、不正 ID 404・他人のレビュー 403（列挙不可）、未認証で講義情報不可、共有キャッシュ禁止、SQL インジェクション的な検索語と LIKE ワイルドカードを文字どおり扱う、ページサイズ上限 |
| security | schema-privacy | 全テーブルの列名に個人識別子（email・ip・session 等）がない、重複防止キーとレビューを結ぶ列がない、レビューの日時は日付のみ、Prisma スキーマにも禁止フィールドがない |
| security | redis-and-logs | 認証・投稿後の全 Redis キーに TTL があり、アドレス・OTP を含まない。ログに秘密が出ない |

### カバレッジ（`src/**/*.ts`、TSX と生成コードを除く）

| 指標 | 値 |
|---|---:|
| 行 | 80.15%（1620/2021） |
| 文 | 76.50%（1850/2418） |
| 関数 | 78.57%（407/518） |
| 分岐 | 67.90%（1056/1555） |

| 領域 | 行カバレッジ |
|---|---:|
| features/statistics | 100.0% |
| features/scoring | 94.3% |
| server/redis | 91.3% |
| server/http | 91.4% |
| server/import | 87.4% |
| server/services | 72.1% |
| app/api（ルート） | 57.3% |

画面コンポーネント（TSX）は E2E で検証しています。管理 API の一部（開講クラスのメタデータ編集・システム操作）は単体のテストがなく、E2E と手動確認のみです。

## 3. E2E テスト（Playwright）

`pnpm build && pnpm test:e2e`：**8 テストすべて成功**（約 16 秒）。
本番ビルド（standalone、`NODE_ENV=production`）に対して、ローカル SMTP シンクと CDP の仮想 WebAuthn 認証器を使って実行します。

| テスト | 内容 |
|---|---|
| トップページ | 非公式であることの明示・免責、未認証での閲覧制限（/search → /auth）、CSP 違反がない |
| ドメイン拒否 | 大学ドメイン以外は送信前に拒否 |
| 学生の主要フロー | OTP 認証 → Cookie 属性（HttpOnly・Secure・SameSite=Lax、JS から読めない、localStorage に秘密なし）→ 検索 → 科目詳細 → 統計（表形式の表示）→ GPA 帯の切り替え（基準未満は抑制表示）→ 8 ステップの投稿 → 管理用シークレットの表示 → 状態確認 → 誤ったシークレットの拒否 → 削除 |
| OTP 再送 | 60 秒間は再送ボタンが無効 |
| 学生形式でないアドレス | 本番設定では認証コードを送らない |
| 管理者：未認証 | 管理画面に入れない |
| 管理者：パスキー | 登録トークンでパスキー登録 → ダッシュボード → ログアウト → パスキーでログイン → トークンの再利用拒否 → 自由記述の承認 → 監査ログ |
| モバイル（Pixel 7） | 主要画面で横スクロールが発生しない |

E2E 実行中のサーバーログ（50 行）を検査し、メールアドレス・8 桁の数字・Cookie・IP が含まれないことを確認しました。

### E2E で見つかり修正した不具合
- 本番ビルドで静的な API ルートの `params` が `undefined` になり、`/api/session` 等が 500 を返していた（開発サーバーと単体テストでは再現しない）。

## 4. 本番構成のスモークテスト（Docker Compose）

`compose.yml` を `SITE_DOMAIN=localhost` で起動して確認（DEPLOYMENT.md「動作確認済みの範囲」）。

| 確認項目 | 結果 |
|---|---|
| 全サービス起動・migrate 適用・worker の初回ジョブ | 成功 |
| `https://localhost/api/health` | 200 `{"status":"ok"}` |
| HTTP → HTTPS | 308 |
| セキュリティヘッダ（CSP・HSTS・X-Frame-Options・Referrer-Policy・Permissions-Policy） | 付与 |
| 別 Origin からの OTP 要求 | 403 |
| Redis 停止中の OTP 要求 / 復旧後 | 503 / 自動回復 |
| Redis 認証なしの接続 / 永続化設定 | 拒否（NOAUTH）/ `save ""`・`appendonly no` |
| worker から外部への通信 | 不可（EAI_AGAIN） |
| コンテナの実行ユーザー | uid 1000（node） |
| ツールイメージでの CSV 取り込み（dry-run）・管理者作成・本番でのシード拒否 | 期待どおり |
| 全コンテナログのメールアドレス・IP・8 桁数字 | 0 件 |

## 5. 負荷試験

`pnpm build && pnpm loadtest --users 50 --duration 60 --think-ms 300`

- 対象：本番ビルド（standalone）をループバックで起動。`*_test` DB に架空のシードデータ（8 科目・29 開講クラス）。
- 仮想ユーザー 50 人が同時に、**実際の OTP 認証**（メール送信 → コード入力）でログインし、
  60 秒間「セッション確認 → 検索 → 科目詳細 → 統計 → レビュー一覧 → 科目ページ（SSR）」を平均 300ms の間隔で繰り返し、最後に 1 件ずつレビューを投稿。
- 仮想ユーザーごとに異なるクライアント IP（RFC 2544 のベンチマーク用アドレス帯）を模擬。

### 結果（2026-12-07T02:31:48Z）

仮想ユーザー 50（成功 50）／経過 61.0 秒／総リクエスト 15,544／**254.8 req/s**／**5xx・接続失敗 0**

全体レイテンシ：p50 144.8ms／**p95 277.2ms**／p99 343.5ms／max 556.4ms

| エンドポイント | 件数 | 5xx/失敗 | p50 ms | p95 ms | p99 ms | max ms |
|---|---:|---:|---:|---:|---:|---:|
| POST /api/auth/request-otp | 50 | 0 | 286.9 | 357.2 | 357.9 | 357.9 |
| POST /api/auth/verify-otp | 50 | 0 | 113.2 | 119.8 | 124.3 | 124.3 |
| PATCH /api/session/preferences | 50 | 0 | 107.7 | 113.2 | 125.8 | 125.8 |
| POST /api/reviews/form-session | 50 | 0 | 123.9 | 132.1 | 132.3 | 132.3 |
| GET /api/session | 2549 | 0 | 38.1 | 66.5 | 84.2 | 120.1 |
| GET /api/courses?q= | 2549 | 0 | 154.2 | 215.9 | 247.5 | 289.2 |
| GET /api/courses/:id | 2549 | 0 | 170.1 | 228.7 | 248.9 | 293.1 |
| GET /api/offerings/:id/statistics | 2549 | 0 | 143.0 | 203.9 | 225.9 | 266.1 |
| GET /api/offerings/:id/reviews | 2549 | 0 | 109.5 | 174.7 | 295.7 | 437.6 |
| GET /courses/:id（SSR） | 2549 | 0 | 245.4 | 344.2 | 471.6 | 556.4 |
| POST /api/reviews | 50 | 0 | 264.2 | 329.2 | 337.9 | 337.9 |

全リクエストのステータスは 200 でした。

### 解釈と注意
- 負荷生成もアプリと同じ 4 vCPU 上で動いているため、アプリ単体の能力より控えめな値です。
- 想定利用（同時 50 人程度）に対して、エラーなく p95 300ms 未満で応答しました。
- 認証は実際のメール送信（ローカル SMTP シンク）を含みます。本番の送信サービスの遅延は含みません。
- シードデータは小規模です。科目数・レビュー数が増えた場合の検索・統計の性能は未測定です（統計は週次スナップショットのため、閲覧時の計算量はレビュー数にほぼ依存しません）。

## 6. CI（GitHub Actions）

`.github/workflows/ci.yml` を GitHub 上で実行し、両ジョブとも成功しました（run 47738430327、2026-12-07）。

| ジョブ | 内容 | 結果 |
|---|---|---|
| test | 型検査・Lint・単体・結合/セキュリティ（Postgres・Redis サービス）・本番ビルド・E2E（Chromium）・依存関係監査 | 成功 |
| docker | app・tools イメージのビルド、compose 設定の検証 | 成功 |

リポジトリが SHA-256 オブジェクト形式のため、`actions/checkout` ではなく git コマンドで取得しています（トークンは `.git/config` に保存しない）。

## 7. 未実施・未確認

- 実ドメインでの TLS 証明書取得、実際の送信メールサービスでの送達（資格情報がないため）
- 支援技術（スクリーンリーダー）による手動のアクセシビリティ検証（E2E ではラベル・ロールでの操作と表形式の代替表示のみ確認）
- 大規模データ（数千科目・数万レビュー）での性能

## 8. Phase 2 の再実行（2026-12-07）

- 単体・結合・セキュリティ・監査：236 件すべて成功（PostgreSQL 17.12・Redis 7.4.12）。`docs/audit-evidence/phase2/vitest-pg17.txt`
  - 追加：保管データの整理（`tests/integration/storage-hygiene.test.ts` 3 件）、削除・編集後の保留（監査 STAT-04 4 件）、
    個人情報の通報による自動非表示の上限（監査 ABUSE-04）、10% 刻みの丸めと不確かさの目安（単体）。
- E2E：8 件成功。`docs/audit-evidence/phase2/e2e-summary.txt`
- 本番 Compose：worker の保管データの整理（挿入順の除去・WAL の切り替え）が動くことを確認。`docs/audit-evidence/phase2/compose-hygiene-smoke.txt`
- **画面での確認をしていないもの**：保留中の表示（「更新待ち」・成績の非表示）、管理画面の自動非表示上限の警告。サーバー側のテストのみ。

## 9. 匿名の投稿権（D-26、2026-12-18）

- 型検査・lint：成功。
- Vitest：31 ファイル・351 件すべて成功（PostgreSQL 17・Redis 7）。`docs/audit-evidence/d26/vitest-summary.txt`
  - 追加：`tests/integration/credentials.test.ts` 15 件（発行の上限 2 回・commitment の再送・日次反映・反映中の 503・TTL の一律化・
    再ログインが必要な場合・形式エラー（指数表記の 500 を修正）・セッションに照合値が平文で残らない・不正な証明 6 種・
    他人の証明の流用・同じ投稿権での再投稿・受付終了・学期の削除）、`tests/unit/credentials.test.ts` 7 件、
    `tests/security/schema-privacy.test.ts` に新しい 3 表の列と外部キーの検査。
  - 監査テスト ABUSE-01 を修正後の表明（2 台目まで投稿でき、3 台目は投稿権を受け取れない）に置き換えた。ANON-01 は
    「サーバーの保存状態に投稿権の秘密がない・nullifier が開講クラスごとに異なる」を確かめる。
- 本番ビルド：成功。E2E：8 件成功（Chromium、ブラウザ内で実際に証明を作成、CSP 違反なし、投稿権の書き出し・読み込み、受付終了の表示）。
  `docs/audit-evidence/d26/e2e-summary.txt`
- Docker：`app`・`tools` イメージのビルドに成功。`app` イメージ内でサーバー側の証明検証が動くこと（正しい証明は true、改変した証明は false）を確認。
  `docs/audit-evidence/d26/docker-verify.txt`
- 依存関係の監査（`pnpm audit --prod --audit-level high`）：Semaphore の推移的依存に既知の脆弱性 5 件（snarkjs 0.5.0・underscore 1.13.6 は
  `@zk-kit/artifacts` の CLI 経由で実行時には読み込まれない。ws 8.17.1 は ethers 経由）。`pnpm.overrides` で修正版に固定し、監査は 0 件。
  固定後に Vitest 351 件・本番ビルド・E2E 8 件を再実行して成功。
- **未実施**：スマートフォン実機・低速回線での証明の所要時間（検証環境の Chromium では E2E の投稿全体で数秒）、本番 Compose 上での日次反映の実行、
  第三者による設計・実装のレビュー、負荷試験（証明の検証は 1 件あたり数十ミリ秒の CPU を使う）。
