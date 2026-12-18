# 履修コンパス（非公式）— 芝浦工業大学 学生向け 匿名講義レビュー

芝浦工業大学の学生有志による**非公式**の講義情報データベースです。
大学およびその関連組織による運営・監修・承認を受けたものではありません。

学生が履修登録の判断材料として、講義の「難易度・学習負荷・評価方法・出席の扱い・成績分布」を、
**匿名で・統計的に配慮された形で**共有するための Web アプリケーションです。

> **公開前の注意**
> このリポジトリは動作するプロダクトですが、**本番公開・実メール送信・ドメイン設定・外部サービス契約は行っていません**。
> 運営者が `docs/RELEASE_CHECKLIST.md` の全項目（特に学生用メール形式の公式確認と法務確認）を完了するまで公開しないでください。

## 特長

- **大学メールアドレスの受信確認のみ**（8 桁 OTP・5 分有効・HMAC 保存・5 回まで）。パスワードなし。在籍の証明ではない（卒業後も大学 Gmail は利用できるため、卒業生を排除できない）。
- **匿名性の設計**：永続 DB にメールアドレス・学籍番号・IP・UA・セッション ID・投稿者を跨いで結び付ける ID を保存しない。
  重複投稿防止は匿名の投稿権（Semaphore v4 のゼロ知識証明）による開講クラスごとの nullifier と学期ごとの発行記録（1 アドレス 1 学期 2 回まで。レビュー ID と結合しない。D-26）、編集・削除はレビューごとの管理用シークレット。
- **構造化レビュー**（出席・課題・評価方法・試験の持ち込み可否・成績など）と、承認制の短い自由記述（300 字）。
- **品質スコアと検知器**（メタデータ整合・入力挙動・重複・外れ値・分布変化・禁止コンテンツ）。スコアで集計重みを調整し、低スコアは保留。
- **統計的プライバシー保護**：講義・GPA 帯ごとに 10 件未満は非表示、成績分布はセル 5 件未満を作らない統合区分、補完的抑制、週次スナップショット、件数は区間表示。
- **鮮度の重み**（半減期 2 年）。GPA による重み付けはしない（GPA 帯は「相性」を見る切り口としてのみ使用）。
- **管理画面**はパスキー（WebAuthn）のみ・公開登録なし。学生のメール・IP・トークン・投稿者の関連付けを表示する画面や API は存在しない。
- 通報・権利者削除依頼・監査ログ・投稿の一時停止。CSV による科目マスタ取り込み（dry-run・差分・ロールバック）。

## 技術スタック

Next.js 16（App Router, standalone）/ React 19 / TypeScript / Tailwind CSS 4 / Prisma 7 + PostgreSQL 17 /
Redis 7（永続化なし）/ Zod 4 / SimpleWebAuthn / Vitest / Playwright / Docker Compose + Caddy

## クイックスタート（ローカル開発）

前提：Node.js 22.12 以上 23 未満、pnpm 10、Docker（Postgres・Redis・Mailpit 用。各自で用意してもよい）

```bash
pnpm install
```

```bash
docker compose -f compose.dev.yml up -d
```

```bash
cp .env.example .env
```

`.env` の秘密鍵欄に、次の出力を貼り付けます（用途ごとに別の値。使い回し禁止）。

```bash
pnpm secrets:generate
```

`.env` の `DATABASE_URL` のパスワードを `sit_dev_password` に変更し、`STUDENT_EMAIL_LOCAL_PART_PATTERN` に
**開発専用の架空パターン**（例 `^st[0-9]{6}$`）を設定します。大学の実際の形式を推測して設定しないでください。

```bash
pnpm prisma generate && pnpm db:migrate && pnpm db:seed
```

```bash
pnpm dev
```

http://localhost:3000 を開き、`st123456@shibaura-it.ac.jp` のような架空アドレスで認証します。
メールは外部へ送信されず、Mailpit（http://localhost:8025）で確認できます。
シードデータはすべて【架空】の科目・教員・レビューです。

管理者を作成するには次のコマンドを実行し、表示された登録トークンを http://localhost:3000/admin/enroll で使います（1 時間有効・1 回限り）。

```bash
pnpm admin:create admin1 "管理者1"
```

## 主なコマンド

| コマンド | 内容 |
|---|---|
| `pnpm dev` / `pnpm build` / `pnpm start` | 開発サーバー / 本番ビルド / 本番起動 |
| `pnpm typecheck` / `pnpm lint` | 型検査 / Lint |
| `pnpm test:unit` / `pnpm test:integration` | 単体 / 結合・セキュリティテスト（`*_test` DB と Redis DB 15 を使用） |
| `pnpm test:e2e` | E2E（本番ビルドに対して実行。先に `pnpm build`） |
| `pnpm test:coverage` | カバレッジ付きで全テスト |
| `pnpm loadtest` | ローカル負荷試験（既定 50 仮想ユーザー × 60 秒） |
| `pnpm import:courses <file.csv> [--apply]` | 科目マスタ取り込み（既定は dry-run）。`--list` / `--rollback <batchId>` |
| `pnpm admin:create <username> "<表示名>"` | 管理者作成（`--reissue` で登録トークン再発行、`--disable` で無効化） |
| `pnpm worker` | 定期処理（週次統計・日次保持期間処理） |
| `pnpm jobs:run statistics\|retention` | 定期処理を手動で 1 回実行 |
| `pnpm secrets:generate` | 用途別の秘密鍵を生成 |

## ドキュメント

| 文書 | 内容 |
|---|---|
| [ARCHITECTURE](docs/ARCHITECTURE.md) | 構成・データフロー・ディレクトリ |
| [THREAT_MODEL](docs/THREAT_MODEL.md) | 脅威モデルと対策 |
| [PRIVACY](docs/PRIVACY.md) | 保存するデータ・しないデータ・保持期間・統計的保護 |
| [SECURITY](docs/SECURITY.md) | 認証・セッション・ヘッダ・レート制限・ログ方針 |
| [DATABASE](docs/DATABASE.md) | テーブル定義と匿名性上の制約 |
| [SCORING](docs/SCORING.md) | 品質スコア・検知器・重み・充実度 |
| [DEPLOYMENT](docs/DEPLOYMENT.md) | 本番構成と手順 |
| [OPERATIONS](docs/OPERATIONS.md) | 日常運用・審査・障害対応 |
| [TEST_REPORT](docs/TEST_REPORT.md) | テスト・負荷試験の実測結果 |
| [DECISIONS](docs/DECISIONS.md) | 設計判断の記録 |
| [KNOWN_LIMITATIONS](docs/KNOWN_LIMITATIONS.md) | 既知の制約と残存リスク |
| [RELEASE_CHECKLIST](docs/RELEASE_CHECKLIST.md) | 公開前チェックリスト |
| [IMPLEMENTATION_PLAN](docs/IMPLEMENTATION_PLAN.md) | 実装計画と進捗 |
| [openapi.yaml](docs/openapi.yaml) | API 仕様 |

## 禁止事項（このサービスで実装しないもの）

ファイル・画像アップロード、試験問題・解答の共有、大学の認証情報の収集や SITRUS・ScombZ への代理ログイン、
成績画面のスクリーンショット、実名プロフィール、学籍番号・メールの保存、投稿者の公開プロフィールや履歴、
フォロー・DM・ランキング、教員の人気ランキング、フィンガープリント、広告・トラッキング・セッションリプレイ、
高 GPA 層の優遇、外部生成 AI へのレビュー本文・認証情報の送信、シラバスの無断大量スクレイピング。

## ライセンス・連絡先

UNLICENSED（運営者が公開時に決定）。連絡先は運営者が `OPERATOR_CONTACT` に設定し、`/legal/contact` に表示されます。
