# ARCHITECTURE v2（Phase 2 の変更と、承認後の目標構成）

最終更新：2026-12-07。Phase 1 の構成は docs/ARCHITECTURE.md。本書はその差分と、設計レビュー待ちの目標構成を示す。
**認証方式・信頼モデル・保存情報の変更は、本書の時点では実装していない**（設計と PoC のみ）。

## 1. Phase 2 で実装した変更（匿名性の要件は変えていない）

```
worker（1 分ごとにスケジュール判定・Redis ロック）
  ├─ 日次 03:00 JST 以降：保持期間処理 → scrubInsertionOrder() → rotateWal()
  │     scrubInsertionOrder：6 表を 1 トランザクションで全行更新（xmin を揃える）→ 主キー順に CLUSTER
  ├─ 毎時：rotateWal()（pg_switch_wal ＋ CHECKPOINT）
  └─ 週次 月曜 04:00 JST 以降：統計スナップショット（据え置き・保留の規則つき）
postgres：wal_recycle=off、track_commit_timestamp=off（CI で検査）
```

| 領域 | 変更 | ファイル | 文書 |
|---|---|---|---|
| 保存データの時刻・順序 | 日次の xmin・物理順の除去、毎時の WAL 切り替え、WAL の再利用停止 | `src/server/jobs/storage-hygiene.ts`、`scripts/worker.ts`、`compose.yml` | TIMING_PRIVACY |
| 公開統計の刻み | 割合を 10% 刻み（公開形式 1.1.0） | `src/features/statistics/privacy.ts`・`public.ts` | DIFFERENTIAL_PRIVACY_STUDY |
| 削除・編集後の保留 | GPA 帯別・成績分布・相関を、変更が 5 件たまる定期更新まで出さない（公開形式 1.2.0）。INTERNAL 層に `pendingChanges`・`memberVersions` を保存 | `src/server/services/statistics-service.ts` | DIFFERENTIAL_PRIVACY_STUDY §3 |
| 管理者の手動再計算 | 定期更新と同じ据え置き・保留の規則に従う | `src/server/services/moderation-service.ts` | 同上 |
| 不確かさの表示 | 件数区間だけから決まる目安、10% 刻み・重複投稿の注記 | `samplingUncertaintyHint`、`stats-dashboard.tsx` | ROBUST_STATISTICS §4 |
| 通報の悪用 | 即時非表示にサイト全体で 1 時間 20 件の上限、管理画面に警告 | `report-service.ts`、`config/rate-limits.json` | ANTI_ABUSE_V2 §4 |
| 学生機能の停止時 | 学生形式のパターン未設定の本番では OTP 要求を 503（メールを送らない） | `auth-service.ts` | Phase 2A |
| E2E の安定化 | OS 割り当てのポート、子プロセスの確実な終了 | `tests/e2e/support/*` | audit-evidence/phase2 |

研究用のコード（`scripts/research/`、`research/`）は本番イメージに含めない（`.dockerignore`）。
頑健な推定量（`src/features/statistics/robust.ts`）は実装とテストのみで、本番の集計には使っていない。

## 2. 匿名の投稿権（2026-12-18 実装。D-19 承認・D-26）

docs/ANONYMOUS_CREDENTIALS_DESIGN.md の方式 C（Semaphore v4 のスコープ別 nullifier）＋学期ごとの発行記録。認証と投稿を分離する（TIMING_PRIVACY の方式 E）。

```
[学期の初めなど、任意の時点]
ブラウザ ── OTP 認証 ──► 発行者（app 内の独立したモジュール。将来は別プロセス・別鍵）
            │               ├─ 発行記録：HMAC(学期鍵, 正規化メール) を学期末まで保存（1 アドレス 1 学期 1 回）
            │               └─ 学期のグループ（Merkle 木）に identity commitment を追加
            ▼
端末内：Semaphore Identity（秘密鍵）を保存。サーバーには送らない

[投稿時：認証しない]
ブラウザ ── 証明（グループの一員であること ＋ nullifier = H(秘密鍵, 開講クラス)）──► レビュー API
                                                                   ├─ 証明を検証
                                                                   └─ (開講クラス, nullifier) が未使用なら保存
```

- レビュー DB に保存するもの：レビュー、`(開講クラス, nullifier)`。nullifier は開講クラスごとに異なり、講義をまたいで結び付かない。
- 発行記録とレビューを結び付ける値は保存しない。発行記録は投稿時刻と無関係な時点で作られる。
- 実装で決めたこと（D-26）：端末の紛失は学期 1 回の再発行（1 学期 2 回まで）、複数端末は書き出し・読み込み、学期は開講クラスの終了日で決め、
  受付は学期の終わりから 6 か月後の月末まで、発行記録・グループは受付終了から 30 日で削除。発行者は app 内のモジュールで、運営者は同一（分離しない）。
- 実際の流れ：発行記録の照合値は OTP 要求時に計算してセッションに暗号化して持ち、投稿権の登録（初回の投稿の直前）で使う。
  発行回数は Redis で数え、日次で順序を混ぜて DB へ反映する（登録と初回の投稿の時刻が DB で並ばないように）。詳細は ANONYMOUS_CREDENTIALS_DESIGN §9。
- 未解決：卒業生・大学院生のアドレス（AUTH-01）、規約・プライバシーポリシーの確定、外部の設計レビュー、スマートフォン実機での所要時間。
- 旧方式（セッションの匿名シークレットから作る HMAC の nullifier）は廃止し、`REVIEW_NULLIFIER_SECRET` は `ISSUANCE_TAG_SECRET` に置き換えた。

## 3. 変わらない原則

- 永続 DB にメールアドレス・学籍番号・IP・UA・端末 ID・セッション ID・投稿者 ID・認証と投稿の対応を保存しない。
- Redis に平文のメールアドレスを置かない。全キーに TTL を付け、永続化しない。
- 用途ごとに別の鍵を使い、不備があれば起動しない。
- 外部の生成 AI に原文・認証情報を送らない。
