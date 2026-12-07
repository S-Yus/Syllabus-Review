"use client";

import { useState } from "react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input, Label, Textarea } from "@/components/ui/input";
import type { ApiError} from "@/lib/client/api";
import { api } from "@/lib/client/api";

export function RightsRequestForm() {
  const [form, setForm] = useState({ contactName: "", contactEmail: "", relationship: "", targetUrl: "", description: "", consent: false });
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
    setForm((f) => ({ ...f, [k]: e.target.type === "checkbox" ? (e.target as HTMLInputElement).checked : e.target.value }));

  if (done) return <Alert variant="ok" title="受け付けました">内容を確認のうえ、ご入力の連絡先にご連絡します。</Alert>;

  return (
    <form
      className="mt-4 space-y-3 rounded-lg border border-border p-4"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        setError(null);
        try {
          await api("/api/rights-requests", {
            method: "POST",
            body: { ...form, targetUrl: form.targetUrl || null, consent: form.consent ? true : undefined },
          });
          setDone(true);
        } catch (err) {
          setError((err as ApiError).message);
        } finally {
          setBusy(false);
        }
      }}
    >
      {error && <Alert variant="danger">{error}</Alert>}
      <div className="space-y-1">
        <Label htmlFor="rr-name">お名前（団体名）</Label>
        <Input id="rr-name" required maxLength={100} value={form.contactName} onChange={set("contactName")} autoComplete="name" />
      </div>
      <div className="space-y-1">
        <Label htmlFor="rr-email">連絡先メールアドレス</Label>
        <Input id="rr-email" type="email" required maxLength={254} value={form.contactEmail} onChange={set("contactEmail")} autoComplete="email" />
      </div>
      <div className="space-y-1">
        <Label htmlFor="rr-rel">投稿との関係（例：当該科目の担当教員）</Label>
        <Input id="rr-rel" required maxLength={100} value={form.relationship} onChange={set("relationship")} />
      </div>
      <div className="space-y-1">
        <Label htmlFor="rr-url">対象ページのURL（本サービス内のURLのみ・任意）</Label>
        <Input id="rr-url" type="url" maxLength={500} value={form.targetUrl} onChange={set("targetUrl")} />
      </div>
      <div className="space-y-1">
        <Label htmlFor="rr-desc">依頼内容（10〜2000文字）</Label>
        <Textarea id="rr-desc" required minLength={10} maxLength={2000} value={form.description} onChange={set("description")} />
      </div>
      <label className="flex items-start gap-2 text-sm">
        <input type="checkbox" className="mt-1 size-4" checked={form.consent} onChange={set("consent")} required />
        連絡先を、この依頼への回答のためにのみ利用し、対応完了から90日後に削除することに同意します。
      </label>
      <Button type="submit" disabled={busy}>{busy ? "送信中…" : "送信する"}</Button>
    </form>
  );
}
