/**
 * 科目マスタ CSV インポート CLI
 *
 *   pnpm import:courses <file.csv>                 dry-run（既定）：検証と差分の表示のみ
 *   pnpm import:courses <file.csv> --apply         検証エラーがなければ 1 トランザクションで適用
 *   pnpm import:courses --list                     適用履歴
 *   pnpm import:courses --rollback <batchId>       バッチのロールバック
 *
 * 公式シラバスの自動スクレイピングは行わない。CSV は運営者が手作業または許諾済みの方法で作成すること。
 */
import "./_env";
import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { closeDbForTests, getDb } from "@/server/db/client";
import { applyImport, parseCsv, planImport, rollbackImport, summarize } from "@/server/import/courses-import";

async function main() {
  const args = process.argv.slice(2);
  if (args[0] === "--list") {
    const batches = await getDb().masterImportBatch.findMany({ orderBy: { createdAt: "desc" }, take: 20 });
    for (const b of batches) console.log(`${b.id}  ${b.createdAt.toISOString()}  ${b.status.padEnd(11)}  rows=${b.rowCount}  ${b.sourceName}  ${JSON.stringify(b.summary)}`);
    return;
  }
  if (args[0] === "--rollback") {
    if (!args[1]) throw new Error("バッチIDを指定してください");
    const r = await rollbackImport(args[1]);
    console.log(`ロールバックしました（${r.reverted}件の変更を取り消し）`);
    return;
  }
  const file = args.find((a) => !a.startsWith("--"));
  if (!file) {
    console.error("使い方: pnpm import:courses <file.csv> [--apply] | --list | --rollback <batchId>");
    process.exitCode = 2;
    return;
  }
  const apply = args.includes("--apply");
  const parsed = parseCsv(readFileSync(file, "utf8"));
  console.log(`ファイル: ${basename(file)}  sha256=${parsed.sha256.slice(0, 16)}…  有効行=${parsed.rows.length}`);
  if (parsed.errors.length) {
    console.error(`検証エラー ${parsed.errors.length}件:`);
    for (const e of parsed.errors) console.error(`  ${e.line}行目: ${e.message}`);
    process.exitCode = 1;
    return;
  }
  const plan = await planImport(parsed.rows);
  for (const w of plan.warnings) console.warn(`警告: ${w}`);
  for (const c of plan.changes) {
    console.log(`${c.action === "create" ? "+" : "~"} ${c.entity.padEnd(10)} ${c.key}  (${c.line}行目)`);
    if (c.action === "update" && c.before) {
      for (const k of Object.keys(c.after)) {
        const b = JSON.stringify(c.before[k] ?? null);
        const a = JSON.stringify(c.after[k] ?? null);
        if (a !== b) console.log(`      ${k}: ${b} → ${a}`);
      }
    }
  }
  console.log(`概要: ${JSON.stringify(summarize(plan))}`);
  if (!apply) {
    console.log("dry-run のため変更していません。適用するには --apply を付けて再実行してください。");
    return;
  }
  if (plan.changes.length === 0) {
    console.log("変更はありません。");
    return;
  }
  const { batchId } = await applyImport(basename(file), parsed);
  console.log(`適用しました。バッチID: ${batchId}（取り消し: pnpm import:courses --rollback ${batchId}）`);
}

main()
  .catch((e) => {
    console.error(`失敗しました: ${(e as Error).message}`);
    process.exitCode = 1;
  })
  .finally(() => closeDbForTests());
