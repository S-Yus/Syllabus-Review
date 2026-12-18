"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { useSession } from "@/components/session-provider";
import { StateMessage } from "@/components/state-message";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardDescription, CardTitle } from "@/components/ui/card";
import { Label, Select } from "@/components/ui/input";
import { CredentialSettings } from "@/features/credentials/credential-settings";
import { MANAGEMENT_STORE_KEY } from "@/features/reviews/components/review-form";
import { GPA_BAND_LABELS } from "@/features/reviews/labels";
import type { ApiError} from "@/lib/client/api";
import { api } from "@/lib/client/api";

export function SettingsPanel() {
  const s = useSession();
  const [band, setBand] = useState("");
  const [msg, setMsg] = useState<{ v: "ok" | "danger"; t: string } | null>(null);
  const [drafts, setDrafts] = useState(0);
  const [stored, setStored] = useState(0);

  // eslint-disable-next-line react-hooks/set-state-in-effect -- 外部状態（ネットワーク・localStorage・セッション）との同期
  useEffect(() => setBand(s.gpaBand ?? ""), [s.gpaBand]);
  const recount = () => {
    let d = 0;
    for (let i = 0; i < localStorage.length; i++) if (localStorage.key(i)?.startsWith("sit-review-draft:")) d++;
    setDrafts(d);
    try {
      setStored((JSON.parse(localStorage.getItem(MANAGEMENT_STORE_KEY) ?? "[]") as unknown[]).length);
    } catch {
      setStored(0);
    }
  };
  // eslint-disable-next-line react-hooks/set-state-in-effect -- 外部状態（ネットワーク・localStorage・セッション）との同期
  useEffect(recount, []);

  if (s.loading) return <StateMessage state="loading" />;

  const saveBand = async () => {
    try {
      await api("/api/session/preferences", { method: "PATCH", body: { gpaBand: band || null } });
      await s.refresh();
      setMsg({ v: "ok", t: "GPA帯を保存しました（このセッション内でのみ保持されます）。" });
    } catch (e) {
      setMsg({ v: "danger", t: (e as ApiError).message });
    }
  };

  return (
    <div className="space-y-4">
      {msg && <Alert variant={msg.v}>{msg.t}</Alert>}
      <Card className="space-y-3">
        <CardTitle>GPA帯</CardTitle>
        <CardDescription>
          「自分と同じGPA帯」の集計表示と、投稿フォームの初期値に使います。サーバー上の匿名セッション（最長30日）にのみ保持され、プロフィールとして公開されることはありません。
          変更しても、過去に投稿したレビューのGPA帯は書き換わりません。
        </CardDescription>
        {s.authenticated ? (
          <div className="flex flex-wrap items-end gap-2">
            <div className="space-y-1">
              <Label htmlFor="gpa">累積GPA帯</Label>
              <Select id="gpa" value={band} onChange={(e) => setBand(e.target.value)} className="w-56">
                <option value="">未設定</option>
                {Object.entries(GPA_BAND_LABELS).map(([k, l]) => (
                  <option key={k} value={k}>{l}</option>
                ))}
              </Select>
            </div>
            <Button onClick={() => void saveBand()}>保存</Button>
          </div>
        ) : (
          <StateMessage state="unauthorized" compact action={{ href: "/auth?next=/settings", label: "認証する" }} />
        )}
      </Card>
      <Card className="space-y-3">
        <CardTitle>この端末に保存されたデータ</CardTitle>
        <CardDescription>認証情報は端末のストレージに保存していません（HttpOnly Cookie のみ）。</CardDescription>
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <span>投稿フォームの下書き：{drafts}件</span>
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              const keys: string[] = [];
              for (let i = 0; i < localStorage.length; i++) {
                const k = localStorage.key(i);
                if (k?.startsWith("sit-review-draft:")) keys.push(k);
              }
              keys.forEach((k) => localStorage.removeItem(k));
              recount();
              setMsg({ v: "ok", t: "下書きを削除しました。" });
            }}
          >
            下書きを削除
          </Button>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <span>レビュー管理情報：{stored}件</span>
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              if (!window.confirm("端末に保存したレビュー管理情報を削除します。控えがないと投稿を編集・削除できなくなります。よろしいですか？")) return;
              localStorage.removeItem(MANAGEMENT_STORE_KEY);
              recount();
              setMsg({ v: "ok", t: "レビュー管理情報を削除しました。" });
            }}
          >
            管理情報を削除
          </Button>
          <Link href="/review/manage" className="text-accent underline">投稿の管理へ</Link>
        </div>
      </Card>
      <CredentialSettings />
      <Card className="space-y-2">
        <CardTitle>データ保持と匿名性</CardTitle>
        <ul className="list-disc space-y-1 pl-5 text-sm text-ink-muted">
          <li>認証コード：5分／匿名セッション：最長30日（7日間操作がなければ失効）</li>
          <li>レート制限用の短期識別情報：最長48時間（日替わりの鍵の保持期間）</li>
          <li>
            学期ごとの発行記録（メールアドレスから計算した照合値と発行回数のみ。投稿とは結び付きません）・重複投稿防止キー：その学期の投稿受付が終わるまで（削除は受付終了から30日以内）
          </li>
          <li>レビューは削除するまで保持します。削除すると公開画面・集計・運用データベースから除外されます。</li>
        </ul>
        <p className="text-sm">
          <Link href="/legal/anonymity" className="text-accent underline">匿名性の仕組みと限界</Link>／
          <Link href="/legal/privacy" className="text-accent underline">プライバシーポリシー</Link>
        </p>
      </Card>
    </div>
  );
}
