"use client";

import { useEffect, useState } from "react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardDescription, CardTitle } from "@/components/ui/card";
import { Label, Textarea } from "@/components/ui/input";
import { exportCredentials, importCredentials, listStoredTerms, removeStoredTerm } from "./client";
import { parseTerm, termCloseDate } from "./terms";
import { formatJstDate } from "@/lib/dates";

function termLabel(term: string) {
  const t = parseTerm(term);
  if (!t) return term;
  return `${t.year}年度${t.half === "S" ? "前期" : "後期"}（${formatJstDate(termCloseDate(term))}まで投稿可）`;
}

/** 匿名の投稿権（この端末に保存した学期ごとの秘密）の確認・書き出し・読み込み・削除（D-26） */
export function CredentialSettings() {
  const [terms, setTerms] = useState<string[]>([]);
  const [exported, setExported] = useState<string | null>(null);
  const [input, setInput] = useState("");
  const [msg, setMsg] = useState<{ v: "ok" | "danger"; t: string } | null>(null);
  const refresh = () => setTerms(listStoredTerms());
  // eslint-disable-next-line react-hooks/set-state-in-effect -- 外部状態（localStorage）との同期
  useEffect(refresh, []);

  return (
    <Card className="space-y-3">
      <CardTitle>投稿権（この端末）</CardTitle>
      <CardDescription>
        レビューの投稿には、学期ごとの匿名の「投稿権」を使います。投稿権の秘密はこの端末にだけ保存され、サーバーには送りません。
        同じ講義へのレビューは、学期ごとに 1 人 1 件です。端末を変えるときは、ここで書き出して新しい端末で読み込んでください。
        秘密を失った場合の再発行は、学期ごとに 1 回までです。
      </CardDescription>
      {msg && <Alert variant={msg.v}>{msg.t}</Alert>}
      <div className="text-sm">
        {terms.length === 0 ? (
          <p className="text-ink-muted">この端末には投稿権がありません（初めて投稿するときに自動で受け取ります）。</p>
        ) : (
          <ul className="list-disc pl-5">
            {terms.map((t) => (
              <li key={t} className="flex flex-wrap items-center gap-2">
                <span>{termLabel(t)}</span>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    if (!window.confirm("この学期の投稿権を端末から削除します。書き出した控えがないと、この学期は再発行（1 回まで）が必要になります。よろしいですか？")) return;
                    removeStoredTerm(t);
                    refresh();
                    setMsg({ v: "ok", t: "投稿権を削除しました。" });
                  }}
                >
                  削除
                </Button>
              </li>
            ))}
          </ul>
        )}
      </div>
      <div className="space-y-2">
        <Button
          variant="outline"
          size="sm"
          disabled={terms.length === 0}
          onClick={() => {
            setExported(exportCredentials());
            setMsg(null);
          }}
        >
          投稿権を書き出す
        </Button>
        {exported && (
          <div className="space-y-1">
            <Label htmlFor="cred-export">書き出した文字列（他人に見せない・送らないでください。この文字列があれば、あなたの代わりに投稿できます）</Label>
            <Textarea id="cred-export" readOnly value={exported} rows={3} className="font-mono text-xs" onFocus={(e) => e.currentTarget.select()} />
          </div>
        )}
      </div>
      <div className="space-y-1">
        <Label htmlFor="cred-import">別の端末で書き出した文字列を読み込む</Label>
        <Textarea id="cred-import" value={input} rows={3} className="font-mono text-xs" onChange={(e) => setInput(e.target.value)} />
        <Button
          size="sm"
          disabled={!input.trim()}
          onClick={async () => {
            try {
              const n = await importCredentials(input);
              setInput("");
              refresh();
              setMsg({ v: "ok", t: `${n} 学期分の投稿権を読み込みました。` });
            } catch {
              setMsg({ v: "danger", t: "読み込めませんでした。書き出した文字列をそのまま貼り付けてください。" });
            }
          }}
        >
          読み込む
        </Button>
      </div>
    </Card>
  );
}
