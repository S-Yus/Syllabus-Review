"use client";

import { Mail, ShieldCheck } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { useSession } from "@/components/session-provider";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input, Label } from "@/components/ui/input";
import type { ApiError} from "@/lib/client/api";
import { api, setCsrfToken } from "@/lib/client/api";

interface Challenge {
  challengeId: string;
  expiresAt: number;
  resendAt: number;
}

function useNow(active: boolean) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [active]);
  return now;
}

function safeNext(next: string | null): string {
  // オープンリダイレクト防止：同一オリジンの相対パスのみ
  if (!next || !next.startsWith("/") || next.startsWith("//") || next.startsWith("/\\")) return "/search";
  return next;
}

export function OtpForm({ next }: { next: string | null }) {
  const router = useRouter();
  const session = useSession();
  const [step, setStep] = useState<1 | 2>(1);
  const [email, setEmail] = useState("");
  const [otp, setOtp] = useState("");
  const [challenge, setChallenge] = useState<Challenge | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const otpRef = useRef<HTMLInputElement>(null);
  const now = useNow(step === 2);

  useEffect(() => {
    if (step === 2) otpRef.current?.focus();
  }, [step]);

  const request = async (resend: boolean) => {
    setBusy(true);
    setError(null);
    setInfo(null);
    try {
      const r = await api<{ challengeId: string; expiresInSeconds: number; resendAfterSeconds: number }>("/api/auth/request-otp", {
        method: "POST",
        body: { email, ...(resend && challenge ? { previousChallengeId: challenge.challengeId } : {}) },
      });
      const t = Date.now();
      setChallenge({ challengeId: r.challengeId, expiresAt: t + r.expiresInSeconds * 1000, resendAt: t + r.resendAfterSeconds * 1000 });
      setOtp("");
      setStep(2);
      if (resend) setInfo("新しい認証コードを送信しました。以前のコードは使用できません。");
    } catch (e) {
      const err = e as ApiError;
      setError(err.status === 429 && err.retryAfter ? `${err.message}（約${Math.ceil(err.retryAfter / 60)}分後）` : err.message);
    } finally {
      setBusy(false);
    }
  };

  const verify = async () => {
    if (!challenge) return;
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ csrfToken: string }>("/api/auth/verify-otp", {
        method: "POST",
        body: { challengeId: challenge.challengeId, otp },
      });
      setCsrfToken(r.csrfToken);
      setEmail(""); // メールアドレスを画面上にも保持しない
      await session.refresh();
      router.push(safeNext(next));
      router.refresh();
    } catch (e) {
      const err = e as ApiError;
      const remaining = (err.details as { remainingAttempts?: number } | undefined)?.remainingAttempts;
      setError(remaining !== undefined ? `${err.message}（残り${remaining}回）` : err.message);
      if (err.code === "OTP_LOCKED" || err.code === "OTP_EXPIRED") setChallenge((c) => (c ? { ...c, expiresAt: 0 } : c));
    } finally {
      setBusy(false);
    }
  };

  const expiresIn = challenge ? Math.max(0, Math.ceil((challenge.expiresAt - now) / 1000)) : 0;
  const resendIn = challenge ? Math.max(0, Math.ceil((challenge.resendAt - now) / 1000)) : 0;

  return (
    <div className="space-y-6">
      <ol className="flex gap-2 text-sm" aria-label="認証の手順">
        <li className={step === 1 ? "font-semibold text-accent" : "text-ink-muted"} aria-current={step === 1 ? "step" : undefined}>
          STEP 1 メールアドレス
        </li>
        <li aria-hidden className="text-ink-muted">→</li>
        <li className={step === 2 ? "font-semibold text-accent" : "text-ink-muted"} aria-current={step === 2 ? "step" : undefined}>
          STEP 2 認証コード
        </li>
      </ol>

      {error && <Alert variant="danger">{error}</Alert>}
      {info && <Alert variant="ok">{info}</Alert>}

      {step === 1 ? (
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            void request(false);
          }}
        >
          <div className="space-y-1">
            <Label htmlFor="email">大学メールアドレス</Label>
            <Input
              id="email"
              type="email"
              inputMode="email"
              autoComplete="email"
              required
              maxLength={254}
              placeholder="xxxx@shibaura-it.ac.jp"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              aria-describedby="email-help"
            />
            <p id="email-help" className="text-xs text-ink-muted">
              @shibaura-it.ac.jp のアドレスのみ利用できます。大学のパスワードは入力不要です。
            </p>
          </div>
          <Button type="submit" disabled={busy || email.length < 3} className="w-full sm:w-auto">
            <Mail className="size-4" aria-hidden />
            {busy ? "送信中…" : "認証コードを送信"}
          </Button>
        </form>
      ) : (
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            void verify();
          }}
        >
          <div className="space-y-1">
            <Label htmlFor="otp">メールに届いた8桁の認証コード</Label>
            <Input
              ref={otpRef}
              id="otp"
              name="otp"
              inputMode="numeric"
              autoComplete="one-time-code"
              pattern="\d{8}"
              maxLength={8}
              required
              value={otp}
              onChange={(e) => setOtp(e.target.value.replace(/\D/g, "").slice(0, 8))}
              className="font-mono text-xl tracking-[0.3em]"
              aria-describedby="otp-help"
            />
            <p id="otp-help" className="text-xs text-ink-muted" aria-live="polite">
              {expiresIn > 0 ? `有効期限まで残り ${Math.floor(expiresIn / 60)}分${String(expiresIn % 60).padStart(2, "0")}秒` : "認証コードの有効期限が切れました。再送してください。"}
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button type="submit" disabled={busy || otp.length !== 8 || expiresIn === 0}>
              <ShieldCheck className="size-4" aria-hidden />
              {busy ? "確認中…" : "認証する"}
            </Button>
            <Button type="button" variant="outline" disabled={busy || resendIn > 0} onClick={() => void request(true)}>
              {resendIn > 0 ? `再送まで${resendIn}秒` : "コードを再送"}
            </Button>
            <Button
              type="button"
              variant="ghost"
              onClick={() => {
                setStep(1);
                setChallenge(null);
                setError(null);
              }}
            >
              メールアドレスを変更
            </Button>
          </div>
        </form>
      )}
    </div>
  );
}
