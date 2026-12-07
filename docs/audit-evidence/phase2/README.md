# Phase 2 検証の記録（2026-12-07）

実行環境：4 vCPU / 16 GiB / Node 22 / Docker 29.9.3。DB は `postgres:17-alpine`（PostgreSQL 17.12）、Redis は `redis:7-alpine`（永続化無効）。

| ファイル | 内容 |
|---|---|
| `e2e-summary.txt` | 本番ビルド（standalone）に対する Playwright E2E。2A と 2G でそれぞれ 8 件成功 |
| `loadtest-pg17.txt` | PostgreSQL 17 上の負荷試験（50 仮想ユーザー × 60 秒） |
| `compose-smoke.txt` | 本番 Compose（Caddy＋app＋worker＋migrate＋PostgreSQL 17＋Redis）の起動確認・バックアップ復元 |
| `vitest-pg17.txt` | 単体・統合・セキュリティ・監査テスト（PostgreSQL 17）。2G で 236 件すべて成功（詳細表示で再実行） |
| `pg-timing-lab.txt` | PostgreSQL 17 の xmin・WAL の COMMIT 時刻・ダンプの行順と、挿入順の除去・`wal_recycle=off` の効果（2D） |
| `compose-hygiene-smoke.txt` | 本番イメージの worker で保管期間処理・挿入順の除去・WAL の切り替えが動くことの確認（2G） |

E2E は、監査時に固定ポート（3200・2525・2526）が他のプロセスに使われていて実行できなかったため、ポートを OS に割り当てさせる方式に変えた
（`tests/e2e/support/env.ts`）。旧固定ポート 3200・2525・2526・3300 を別プロセスで占有した状態でも 8 件成功し、終了後に
アプリ・SMTP シンクのプロセスが残らないことを `ps` で確認した。
