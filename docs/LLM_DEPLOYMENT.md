# ローカル推論サーバーの配置（LLM Deployment）

設計は [LLM_MODERATION.md](LLM_MODERATION.md)。**推論サーバーをインターネットに公開しない。外部クラウド LLM は使わない。**

> 検証状況：アプリと llama-cpp-python の OpenAI 互換サーバー（Qwen3-4B / Qwen3-1.7B、CPU）の組み合わせは実機で確認した。`compose.llm.yml`（llama.cpp 公式イメージ・Ollama）・vLLM・WireGuard 構成は、この環境に Docker デーモンと該当ネットワークがないため **未検証**。

## 1. 推論サーバーに与える権限

推論プロセスは「テキストを受け取り、構造化テキストを返す」ことだけを行う。

| 権限 | 構成 |
|---|---|
| DB・Issuer DB・Redis | 到達不可（別の内部ネットワーク `llm`。backend に参加しない） |
| メール送信・Web アクセス | 不可（`internal: true`＝外向き通信なし） |
| ファイル操作 | 重みの読み取り専用マウントのみ。ルートファイルシステムは読み取り専用、tmpfs 16 MB |
| シェル・任意 API・ツール呼び出し | アプリは tools / function calling を送らない。サーバーに拡張機能を入れない |
| 受信 | アプリからのみ。OpenAI 互換サーバーは API キー必須（本番で 32 バイト以上） |

## 2. 構成 A：同じ VPS で CPU 推論

```bash
mkdir -p models secrets
# 重みを取得（Qwen3-4B Q4_K_M、Apache-2.0、ゲートなし）。取得元とリビジョンを記録する
curl -L -o models/Qwen3-4B-Q4_K_M.gguf \
  https://huggingface.co/Qwen/Qwen3-4B-GGUF/resolve/bc640142c66e1fdd12af0bd68f40445458f3869b/Qwen3-4B-Q4_K_M.gguf
sha256sum models/Qwen3-4B-Q4_K_M.gguf   # → MODERATION_LLM_MODEL_SHA256 と照合
openssl rand -base64 32 | tr -d '\n' > secrets/llm_api_key && chmod 600 secrets/llm_api_key
# .env.production に MODERATION_LLM_*（compose.llm.yml 冒頭の例）と同じ API キーを設定
docker compose -f compose.yml -f compose.llm.yml up -d
```

- 資源の目安（実測、[LLM_EVALUATION.md](LLM_EVALUATION.md)）：4B Q4_K_M を llama-cpp-python（n_ctx 4096、4 スレッド）で動かすと、推論プロセスの RSS は最大 約 7 GB（mmap した重みを含む）、平均 2.7〜2.8 コア、1 件 p50 約 9 秒・p95 約 24 秒。app・Postgres・Redis と同居させるなら **8 vCPU / 16 GB 程度を目安**とし、`LLM_CPUS` とメモリ上限で推論を制限する（`compose.llm.yml` の上限 5 GB は llama.cpp 公式サーバーを想定した値で未検証。実測に合わせて調整すること）。資源が足りなければ構成 B（別の閉域ワークステーション）にする。
- 遅延が大きい場合は 1.7B（Q8_0）に切り替えられる（精度は評価を参照）。
- `MODERATION_LLM_TIMEOUT_MS` は 1 件の最悪遅延より長くする（CPU では 30000 程度）。

### llama.cpp サーバーの設定の要点

- `--api-key-file`：API キー。
- `--log-disable`：本文・プロンプトをログに出さない（バージョンにより出力内容が変わるため、導入時に `docker logs` で本文が出ないことを確認する）。
- `--no-webui`：Web UI を無効化。`/slots` などの管理エンドポイントは既定で無効のまま使う。
- `--parallel 1 -c 4096 -n 512`：同時 1 件・文脈 4096・出力 512 トークン。アプリ側にも同じ上限がある。
- イメージは運用時にダイジェストで固定する。

### Ollama を使う場合

```bash
docker compose -f compose.yml -f compose.llm.yml --profile ollama up -d ollama
# モデルの取得だけは外向き通信が必要。内部ネットワークでは取得できないため、別途取得してボリュームに入れる
```

Ollama には API 認証がない。`llm` ネットワーク以外に置かないこと。`MODERATION_LLM_PROVIDER=ollama`、`MODERATION_LLM_URL=http://ollama:11434`、`MODERATION_LLM_MODEL=qwen3:4b`。この環境では registry.ollama.ai に到達できず、Ollama 実機は未検証。

## 3. 構成 B：別の閉域ワークステーション（GPU 等）

```
[VPS: app] ──WireGuard (10.8.0.0/24)──▶ [WS: llama-server / vLLM 10.8.0.2:8080]
```

- WireGuard でトンネルを張り、推論サーバーは **WireGuard のインターフェースにだけ** bind する（`--host 10.8.0.2`）。WS のファイアウォールで 8080 を VPS の WireGuard アドレス（10.8.0.1）からのみ許可。
- サービス認証：OpenAI 互換サーバーの API キー（必須）。WireGuard の鍵と合わせた二重の認証。
- `MODERATION_LLM_URL=http://10.8.0.2:8080`。アプリは公開ホスト名・グローバル IP を起動時に拒否する。
- WS 側でもログ・履歴を保存しない設定にし、テレメトリ・クラッシュレポートを無効化する（vLLM は `VLLM_NO_USAGE_STATS=1`、`DO_NOT_TRACK=1`、`--disable-log-requests` 相当。バージョンごとに確認）。
- WS が停止・スリープしても、アプリは遮断器で UNAVAILABLE（＝管理者確認）に落ちる。

## 4. テレメトリ・学習

- 推論サーバーの利用統計・クラッシュレポートを外部に送らない（外向き通信を遮断した配置で担保）。
- 投稿本文で学習・微調整しない。評価に使うのは合成データ（`eval/moderation/dataset.jsonl`）のみ。

## 5. 運用

- 管理画面 → システム「自由記述の自動確認」で状態・モデル・版・件数を見る。異常時は「LLM 確認を停止」（全件管理者確認に切り替わる。投稿は止まらない）。
- モデル・プロンプト・方針を変えたら `scripts/moderation/evaluate.ts` で評価し、[LLM_EVALUATION.md](LLM_EVALUATION.md) に結果を追記してから切り替える。
- 停止中に投稿された自由記述は「未確認で保留」に数えられる。管理者が通常どおり審査する。
