# DATABASE

PostgreSQL 17 / Prisma 7（`prisma/schema.prisma`、マイグレーションは `prisma/migrations/`）。
テーブル名・列名は snake_case。ID はランダム UUID v4（時刻情報を含まない）。

## 匿名性のための制約

1. **個人識別子の列を作らない**：email・student_id・ip・user_agent・session_id・device・author/poster 等の列は禁止。
   `tests/security/schema-privacy.test.ts` が `information_schema.columns` の全列名を検査し、許可リスト
   （`rights_requests.contact_email`・`contact_name`、`admin_credentials.device_type`）以外を拒否します。
2. **レビューと重複防止キーを結合しない**：`review_submission_keys` は `review_id` を持たない。
3. **日時は日付のみ**：レビュー・通報は `created_date`（DATE）。挿入順や秒単位の時刻から認証ログと突き合わせられないようにする。
4. **秘密は HMAC のみ**：管理用シークレット・通報の nullifier は HMAC 値のみ保存。レビューの nullifier は Semaphore の証明の出力（開講クラスごとに独立）。

## テーブル

### マスタ

| テーブル | 主な列 | 説明 |
|---|---|---|
| `departments` | code, valid_from_year, faculty_name, department_name | 学科（年度で改組を表現） |
| `courses` | course_code（一意）, name_ja, name_en, credits, course_type, department_id | 科目 |
| `instructors` | external_key（一意）, display_name | 教員（公開シラバス上の表示名のみ。人気順位は作らない） |
| `course_offerings` | course_id, academic_year, semester, section_code, campus, official_format, start_date, end_date, grade_release_date, grading_scheme, syllabus_url, metadata_status, metadata_version | 開講クラス（レビュー・統計の単位）。`(course_id, academic_year, semester, section_code)` 一意 |
| `offering_instructors` | offering_id, instructor_id, role | 担当教員 |
| `offering_schedules` | offering_id, day_of_week, period, note | 曜日・時限 |
| `offering_metadata` | change_flags, exclude_from_cross_year, official_assessment_weights | 教員・評価方法の変更など年度比較の注意 |
| `master_import_batches` / `master_import_changes` | source_name, file_sha256, status / seq, entity, action, before, after | CSV 取り込みの履歴とロールバック用の差分 |

### レビュー

| テーブル | 主な列 | 説明 |
|---|---|---|
| `reviews` | offering_id, gpa_band, acquired_grade, 構造化項目一式, comment, comment_status, status, quality_score, scoring_version, metadata_version, created_date, updated_date, edit_version | レビュー本体。投稿者を表す列はない |
| `review_flags` | review_id, flag_type, severity, reason_code, penalty, detector_version, resolution_status | 検知器の結果（審査用） |
| `review_receipts` | review_id, receipt_hash（一意）, revoked | 管理用シークレットの HMAC |
| `review_submission_keys` | (offering_id, nullifier_hash), expires_date | 重複投稿防止。nullifier は投稿権の証明の出力。学期の受付終了の翌日に削除（D-26） |

### 匿名の投稿権（D-19・D-26）

| テーブル | 主な列 | 説明 |
|---|---|---|
| `issuance_records` | (term, tag), count | 学期ごとの発行記録。tag = `HMAC(ISSUANCE_TAG_SECRET, 学期 ‖ 正規化メール)`、count ≤ 2。時刻の列なし。日次で一括反映 |
| `credential_members` | (term, leaf_index), commitment（学期内で一意） | 学期のグループ（Merkle 木の葉）。メール・発行記録と結び付かない |
| `credential_roots` | (term, size), root | グループの各時点の根（証明の検証に使う）。`(term, root)` に索引 |

3 表とも外部キー・時刻の列を持たず、学期の受付終了から 30 日で学期ごと削除します。

`reviews.status`：`PUBLISHED`（公開）/ `PENDING`（保留）/ `REJECTED` / `HIDDEN` / `DELETED`。
`reviews.comment_status`：`PENDING`（承認待ち）/ `APPROVED` / `REJECTED`。自由記述は `APPROVED` のみ公開。

### 通報・審査・運用

| テーブル | 主な列 | 説明 |
|---|---|---|
| `reports` | review_id（任意）, offering_id, reason, description, status, created_date, resolved_date | 通報。通報者の情報なし |
| `report_submission_keys` | (target_key, nullifier_hash), expires_date | 重複通報防止。35 日で削除 |
| `course_statistics` | stat_key, scope, layer, offering_id, course_id, academic_year, gpa_band, review_count, effective_sample_size, payload, privacy_status, snapshot_version, algorithm_version, calculated_date | 統計スナップショット。`layer=INTERNAL` は API から返さない |
| `admin_users` | username, display_name, disabled | 管理者 |
| `admin_credentials` | id（credential ID）, public_key, counter, transports, device_type, backed_up | パスキー |
| `admin_enrollment_tokens` | token_hash, expires_at, used_at | 登録トークン（HMAC）。使用済み・期限切れは日次削除 |
| `moderation_actions` | admin_id, target_type, target_id, action, reason_code, note, created_at | 監査ログ。180 日 |
| `rights_requests` | contact_name, contact_email, relationship, target_url, description, status, purge_after | 権利者削除依頼 |
| `system_settings` | key, value | 投稿一時停止・最終実行日時など |

## インデックス

- `reviews (offering_id, status)`：公開レビュー・統計の取得
- `reviews (created_date)`：短期間の分布変化の検知
- `review_flags (flag_type, resolution_status)`：審査キュー
- `review_submission_keys (expires_date)` / `report_submission_keys (expires_date)`：保持期間処理
- `course_statistics (offering_id, layer)` / `(course_id, layer)`：公開統計の取得

## マイグレーション

```bash
pnpm db:migrate
```

本番では compose の `migrate` サービスが起動時に `prisma migrate deploy` を 1 回実行します。
破壊的な変更（列の削除・型変更）は、旧版のアプリが動作している間に実行しないよう 2 段階で行ってください。

## バックアップ

- `pg_dump` による日次バックアップを推奨（OPERATIONS.md）。バックアップにも個人識別子は含まれません。
- バックアップを保持する期間は、保持期間処理で削除した行がバックアップに残る期間になります。
  プライバシーポリシーに記載した保持期間と矛盾しないよう、バックアップの保持は 30 日以内とし、暗号化して保管してください。
