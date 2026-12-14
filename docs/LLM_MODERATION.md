# ローカル LLM による自由記述の意味的確認（Semantic Moderation Engine）

関連文書：判定方針は [MODERATION_POLICY.md](MODERATION_POLICY.md)、評価結果は [LLM_EVALUATION.md](LLM_EVALUATION.md)、配置は [LLM_DEPLOYMENT.md](LLM_DEPLOYMENT.md)。

## 1. 目的と前提

- NG ワード辞書では拾えない、文脈に依存する問題（人格攻撃・差別・脅迫・個人情報・プライバシー侵害・根拠のない重大な告発・試験問題の転載・不正の助長・スパム・講義と無関係な内容・判定器への指示）を、**投稿前に**投稿者へ知らせる。
- 正当な批判・低評価・不満・改善要望を不当に排除しない。教員への肯定・否定は同じ基準で扱う。
- **LLM は真偽の判定器ではない**。告発が本当かどうかは判断できないため、「根拠の示されない重大な告発」は人の確認に回すだけにする。
- **LLM の出力は助言にとどまる**。最終判定はバックエンドの `ModerationPolicyEngine` が、検証済みのカテゴリと決定論的検出の結果から決める。モデルが自己申告する確信度は確率として扱わない（出力スキーマに含めず、含まれていれば拒否する）。
- 自由記述は従来どおり **全件管理者承認**（`config/scoring.json` の `comments.requireApproval: true`）。自動確認は、公開前の手戻りを減らし、管理者の優先度付けを助けるためのもの。運営者が `requireApproval` を外した場合だけ、「LLM が確認して ALLOW かつ規則検出なし」の記述が自動承認の対象になる。

## 2. 構成

```
投稿フォーム（ステップ6「次へ」）
  └─ POST /api/reviews/moderate-comment ─┐
投稿・編集（POST /api/reviews, PATCH /api/reviews/:id）
  └─ enforceCommentModeration ───────────┤
                                         ▼
                   SemanticModerationService (src/server/moderation/service.ts)
   1. normalizeComment（NFKC・不可視文字除去）
   2. PersonalInformationDetector（決定論的）── 明確な個人情報 → BLOCK、LLM に送らない
   3. RuleBasedContentDetector（決定論的・非ブロック）── NG 語・伏字・分割・指示文の検出
   4. 停止スイッチ → Circuit Breaker → 有界キュー（同時実行数・待機数）→ タイムアウト・再試行上限
   5. ModerationProvider（OllamaProvider / OpenAICompatibleLocalProvider / MockModerationProvider）
   6. ModerationResultValidator（Zod 厳格検証・サイズ上限・引用の照合）
   7. ModerationPolicyEngine（カテゴリ→判定の表、規則検出による引き上げ、修正案ガード）
                                         ▼
       判定（ALLOW / REQUEST_REVISION / HUMAN_REVIEW / BLOCK）
       Redis: modres:{HMAC(セッションID, 本文)} … 判定のみ・2時間
       DB: comment_moderations … 判定・カテゴリ・バージョンのみ（本文・引用・修正案・時刻なし）
```

| モジュール | ファイル |
|---|---|
| RuleBasedContentDetector | `src/features/moderation/rules.ts`（`normalize.ts`） |
| PersonalInformationDetector | `src/features/moderation/pii.ts` |
| SemanticModerationService | `src/server/moderation/service.ts` |
| ModerationProvider | `src/server/moderation/providers/{types,openai-compatible,ollama,mock}.ts` |
| ModerationPolicyEngine | `src/features/moderation/policy.ts` |
| ModerationResultValidator | `src/features/moderation/validator.ts` |
| ModerationQueue / Circuit Breaker | `src/server/moderation/resilience.ts` |
| 修正案ガード | `src/features/moderation/revision.ts` |
| プロンプト・出力スキーマ | `src/features/moderation/prompt.ts` |
| 投稿前 API・投稿時の強制 | `src/server/moderation/gate.ts`、`src/app/api/reviews/moderate-comment/route.ts` |
| 管理機能 | `src/server/moderation/admin.ts`、`/api/admin/moderation?kind=llm`、`/api/admin/moderation/:id/llm-feedback`、`/api/admin/system`（停止スイッチ） |
| 修正 UI | `src/features/reviews/components/comment-check.tsx` |

### Provider

- `openai_compatible`：llama.cpp（`llama-server`）・vLLM・Ollama の `/v1` に対応。`POST /v1/chat/completions`、temperature 0・seed 0、`response_format` は `json_schema`（strict）または `json_object`＋スキーマ（llama-cpp-python の server 用）。
- `ollama`：`POST /api/chat`、`format` に JSON スキーマ、`think:false`（`MODERATION_LLM_NO_THINK`）。
- `mock`：開発・テスト専用。`NODE_ENV=production` では環境変数の検証とコンストラクタの両方で拒否。
- 共通：リダイレクトに従わない、応答サイズ上限、`AbortSignal` によるタイムアウト、出力上限での打ち切り（`finish_reason=length`）は失敗扱い。tools / function calling は送らない。
- **外部クラウド LLM へのフォールバックはない**。接続先 URL は閉域（ループバック・プライベートアドレス・CGNAT・内部ホスト名）のみ許可し、公開ホスト・認証情報入り URL は起動時に拒否する（`src/lib/config/llm-endpoint.ts`）。

### モデルの切り替えと版管理

`MODERATION_LLM_PROVIDER`・`MODERATION_LLM_URL`・`MODERATION_LLM_MODEL` を変えるだけで切り替わる。管理画面と `comment_moderations` には、モデル名・リビジョン（`MODERATION_LLM_MODEL_REVISION`）・量子化（`MODERATION_LLM_QUANTIZATION`）・重みの SHA-256（`MODERATION_LLM_MODEL_SHA256`）・プロンプト版（`PROMPT_VERSION`）・方針版（`MODERATION_POLICY_VERSION`）・検出器版を記録・表示する。SHA-256 は運用者が重みを配置したときに計算して設定する値で、アプリは重みファイルを読まない（推論サーバーが実際にその重みを読み込んでいることはアプリから検証できない。運用手順で担保する）。

## 3. プライバシー

- 推論サーバーに送るのは **正規化した自由記述の本文と、固定のガイドライン（システムプロンプト）だけ**。メールアドレス・学籍番号・セッショントークン・匿名資格・Identity Commitment・Nullifier・GPA帯・成績・IP アドレス・他のレビュー・投稿履歴は送らない（`tests/integration/comment-moderation.test.ts` で送信内容を検査）。
- 本文に明確な個人情報（メール・電話・学籍番号の形式・URL・SNS アカウント・住所・HTML）があれば、**LLM に送る前に**投稿者へ修正を求める。
- 本文は JSON 文字列の値として埋め込む（`{"review_text": "..."}`）。区切り文字の偽装で本文の外に出られない。
- アプリは本文・プロンプト・モデル出力・引用・修正案をログ・DB・Redis に保存しない。投稿前 API の結果は「セッションID＋本文」の HMAC をキーに **判定だけ** を 2 時間保持する（投稿時に再推論しないため）。ログには失敗の種別コードのみ。
- 統計は日別の件数（判定・出どころ・失敗種別・カテゴリ・遅延区分・修正案の採用数）だけを Redis に 35 日保持する。投稿者単位の集計はしない。
- 推論サーバー側の保存しない設定（ログ無効・読み取り専用・外向き通信なし）は [LLM_DEPLOYMENT.md](LLM_DEPLOYMENT.md)。アプリから推論サーバーのログ設定は検証できないため、運用で担保する。
- 投稿データを学習・微調整に使わない。管理者の訂正は誤判定統計のためだけに保存し、書き出し機能はない。

## 4. 障害時の動作

| 状況 | 動作 |
|---|---|
| 推論サーバー停止・タイムアウト・キュー満杯・遮断器 open | 判定 `HUMAN_REVIEW`（出どころ UNAVAILABLE）。投稿は受け付け、自由記述は PENDING。自動公開しない |
| 停止スイッチ（管理画面 → システム） | LLM を呼ばず `HUMAN_REVIEW`（出どころ DISABLED） |
| 壊れた JSON・未知のカテゴリ・不正な列挙値・巨大な出力 | 再試行（既定 1 回）後も不正なら UNAVAILABLE 扱い |
| DB 障害で停止スイッチを読めない | 停止扱い（安全側） |
| Redis 障害 | 判定キャッシュなしで投稿時に再確認（統計は欠落） |

検索・レビュー閲覧・統計・構造化された回答の投稿・通報・管理機能は LLM に依存しない（統合テストで確認）。

上限の既定値：タイムアウト 20 秒/回、再試行 1 回、同時実行 1、待機 8、出力 512 トークン、遮断器は連続 3 失敗で 30 秒停止。投稿前 API はセッションあたり 10 分 20 回・1 日 100 回。推論 API はアプリ以外から到達できない配置にし、OpenAI 互換サーバーには API キー（本番で 32 バイト以上必須）を設定する。

## 5. 修正 UI

投稿フォームのステップ 6 で「次へ」を押すと確認する（数秒〜数十秒）。`REQUEST_REVISION` / `BLOCK` のとき：

- 該当箇所（本文からの完全一致の引用のみ表示。本文にない引用はモデルの作文として捨てる）、カテゴリ、理由、修正案を表示する。すべてテキストとして表示し、HTML として解釈しない。
- 「修正案を使う」：押したときだけ本文を置き換える。置き換えた本文は「次へ」で **再確認** される。
- 「自分で書き直す」：入力欄に戻る。
- 「このまま管理者に確認を依頼する」：投稿は受け付け、自由記述は管理者の確認まで公開しない。決定論的に検出した個人情報（BLOCK・出どころ RULES）は依頼できない。
- 修正前の本文はサーバーに保存しない（端末の下書きは従来どおり 24 時間で消える）。

修正案は、意味を保つ・新しい事実を足さない・批判を称賛に変えない、をプロンプトで指示したうえで、`checkRevision` が「元にない数字」「元にない事実語（学習時間・課題・試験・配点など）」「元にない称賛語」「個人情報」「NG 語・指示文の残存」「長すぎる」「長文で元の文章とほぼ重ならない」を検出したら表示しない。**ガードは語の照合であり、意味の保存を保証しない**（評価は [LLM_EVALUATION.md](LLM_EVALUATION.md)）。

サーバーは投稿・編集時にも同じ判定を強制する（投稿前 API を飛ばしても回避できない）。修正が必要で管理者確認の依頼もない場合は 422（`COMMENT_REVISION_REQUIRED` / `COMMENT_BLOCKED`）を返し、構造化された回答も登録しない。

## 6. 妥当性スコアとの分離

- 自由記述の判定は `qualityScore`・公開状態（`status`）・統計への算入に影響しない。影響するのは `commentStatus` だけ（統合テストで、同じ構造化回答で記述の判定だけ違う 2 件の品質スコアが等しいことを確認）。
- 既存の規則（NG 語による HOLD_COMMENT、個人情報による投稿拒否）はそのまま。NG 語の減点は監査 ALG-02 で 0 にしたまま。

## 7. 管理機能

- システム画面：状態（設定・有効/停止・推論サーバーの応答・遮断器）、モデル名・版・量子化・SHA-256、プロンプト・方針・検出器の版、キュー、直近 14 日の件数（確認・修正依頼・要確認・投稿不可・修正案の採用・管理者確認の依頼）、未確認で保留中の件数、誤判定の目安、停止スイッチ。
- 自由記述審査：各記述の自動判定・出どころ・カテゴリ・投稿者の確認依頼の有無。判定の訂正（妥当／誤判定と正しい判定）。
- 誤判定の目安は、自動判定と管理者の最終判断（承認・却下）、明示的な訂正の突き合わせ。**管理者が確認した記述だけが対象**（選択バイアスあり）。
- 投稿者単位の監視、本文の追加保存、許可のない学習は行わない。

## 8. 未検証事項・残存リスク

[LLM_EVALUATION.md](LLM_EVALUATION.md) の「未検証事項」と [THREAT_MODEL.md](THREAT_MODEL.md) の LLM の節を参照。主なもの：

- 評価データは合成で、人手によるラベル確認は未実施（手順のみ用意）。実際の投稿での性能は不明。
- Gemma 3 は利用規約への同意（ゲート）が必要で、この環境では取得・評価していない。Qwen3-8B・Gemma 3 12B も未評価。
- Ollama・vLLM の実機、Docker 構成、WireGuard 構成は未検証（コードとテストスタブのみ）。
- CPU 推論の遅延は 1 件 8〜30 秒程度で、投稿が集中すると待機上限で UNAVAILABLE（＝管理者確認）が増える。
