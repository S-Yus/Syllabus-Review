"use client";

import { startAuthentication, startRegistration } from "@simplewebauthn/browser";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input, Label } from "@/components/ui/input";
import { ApiError, api } from "@/lib/client/api";

function describe(e: unknown): string {
  if (e instanceof ApiError) return e.message;
  if (e instanceof Error && e.name === "NotAllowedError") return "パスキーの操作がキャンセルされたか、時間切れになりました。";
  return "認証に失敗しました。";
}

export function AdminLoginForm() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <div className="space-y-3">
      {error && <Alert variant="danger">{error}</Alert>}
      <Button
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          setError(null);
          try {
            const { challengeId, options } = await api<{ challengeId: string; options: Parameters<typeof startAuthentication>[0]["optionsJSON"] }>(
              "/api/admin/auth/login/options",
              { method: "POST", body: {} },
            );
            const response = await startAuthentication({ optionsJSON: options });
            await api("/api/admin/auth/login/verify", { method: "POST", body: { challengeId, response } });
            router.replace("/admin");
            router.refresh();
          } catch (e) {
            setError(describe(e));
          } finally {
            setBusy(false);
          }
        }}
      >
        {busy ? "認証中…" : "パスキーでログイン"}
      </Button>
    </div>
  );
}

export function AdminEnrollForm() {
  const router = useRouter();
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <form
      className="space-y-3"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        setError(null);
        try {
          const { challengeId, options } = await api<{ challengeId: string; options: Parameters<typeof startRegistration>[0]["optionsJSON"] }>(
            "/api/admin/auth/register/options",
            { method: "POST", body: { enrollmentToken: token.trim() } },
          );
          const response = await startRegistration({ optionsJSON: options });
          await api("/api/admin/auth/register/verify", { method: "POST", body: { challengeId, response } });
          setToken("");
          router.replace("/admin");
          router.refresh();
        } catch (err) {
          setError(describe(err));
        } finally {
          setBusy(false);
        }
      }}
    >
      {error && <Alert variant="danger">{error}</Alert>}
      <div className="space-y-1">
        <Label htmlFor="token">登録トークン（CLIで発行、1時間有効・1回限り）</Label>
        <Input id="token" value={token} onChange={(e) => setToken(e.target.value)} autoComplete="off" spellCheck={false} required />
      </div>
      <Button type="submit" disabled={busy || !token}>{busy ? "登録中…" : "パスキーを登録"}</Button>
    </form>
  );
}
