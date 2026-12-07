"use client";

import { Flag } from "lucide-react";
import { useId, useRef, useState } from "react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Label, Select, Textarea } from "@/components/ui/input";
import { REPORT_REASON_LABELS } from "@/features/reviews/labels";
import type { ApiError} from "@/lib/client/api";
import { api } from "@/lib/client/api";

export function ReportDialog({ endpoint, targetLabel }: { endpoint: string; targetLabel: string }) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  const [reason, setReason] = useState("INACCURATE");
  const [description, setDescription] = useState("");
  const [state, setState] = useState<{ kind: "idle" | "busy" | "done" | "error"; message?: string }>({ kind: "idle" });

  const submit = async () => {
    setState({ kind: "busy" });
    try {
      await api(endpoint, { method: "POST", body: { reason, description: description || null } });
      setState({ kind: "done" });
    } catch (e) {
      setState({ kind: "error", message: (e as ApiError).message });
    }
  };

  return (
    <>
      <Button type="button" variant="ghost" size="sm" onClick={() => ref.current?.showModal()} aria-haspopup="dialog">
        <Flag className="size-3.5" aria-hidden />
        {targetLabel}を通報
      </Button>
      <dialog
        ref={ref}
        aria-labelledby={`${id}-title`}
        className="m-auto w-[min(32rem,calc(100vw-2rem))] rounded-lg border border-border bg-surface p-0 text-ink backdrop:bg-black/40"
        onClose={() => setState({ kind: "idle" })}
      >
        <form
          method="dialog"
          className="space-y-4 p-5"
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          <h2 id={`${id}-title`} className="text-lg font-semibold">{targetLabel}を通報</h2>
          {state.kind === "done" ? (
            <Alert variant="ok" title="通報を受け付けました">
              管理者が内容を確認します。通報件数だけで自動的に削除されることはありません。
            </Alert>
          ) : (
            <>
              {state.kind === "error" && <Alert variant="danger">{state.message}</Alert>}
              <div className="space-y-1">
                <Label htmlFor={`${id}-reason`}>理由</Label>
                <Select id={`${id}-reason`} value={reason} onChange={(e) => setReason(e.target.value)}>
                  {Object.entries(REPORT_REASON_LABELS).map(([k, l]) => (
                    <option key={k} value={k}>{l}</option>
                  ))}
                </Select>
              </div>
              <div className="space-y-1">
                <Label htmlFor={`${id}-desc`}>詳細（任意・500文字以内）</Label>
                <Textarea id={`${id}-desc`} maxLength={500} value={description} onChange={(e) => setDescription(e.target.value)} />
                <p className="text-xs text-ink-muted">ご自身や他人の個人情報は書かないでください。通報者を識別する情報は保存しません。</p>
              </div>
            </>
          )}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={() => ref.current?.close()}>閉じる</Button>
            {state.kind !== "done" && (
              <Button type="submit" disabled={state.kind === "busy"}>{state.kind === "busy" ? "送信中…" : "通報する"}</Button>
            )}
          </div>
        </form>
      </dialog>
    </>
  );
}
