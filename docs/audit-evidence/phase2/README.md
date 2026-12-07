# Phase 2A 検証の記録（2026-12-07）

実行環境：4 vCPU / 16 GiB / Node 22 / Docker 29.9.3。DB は `postgres:17-alpine`（PostgreSQL 17.12）、Redis は `redis:7-alpine`（永続化無効）。

| ファイル | 内容 |
|---|---|
| `e2e-summary.txt` | 本番ビルド（standalone）に対する Playwright E2E。8 件成功 |
| `loadtest-pg17.txt` | PostgreSQL 17 上の負荷試験（50 仮想ユーザー × 60 秒） |
| `compose-smoke.txt` | 本番 Compose（Caddy＋app＋worker＋migrate＋PostgreSQL 17＋Redis）の起動確認・バックアップ復元 |
| `vitest-pg17.txt` | 単体・統合・セキュリティ・監査テスト（PostgreSQL 17） |

E2E は、監査時に固定ポート（3200・2525・2526）が他のプロセスに使われていて実行できなかったため、ポートを OS に割り当てさせる方式に変えた
（`tests/e2e/support/env.ts`）。旧固定ポート 3200・2525・2526・3300 を別プロセスで占有した状態でも 8 件成功し、終了後に
アプリ・SMTP シンクのプロセスが残らないことを `ps` で確認した。
