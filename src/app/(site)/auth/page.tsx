import type { Metadata } from "next";
import Link from "next/link";
import { Card, CardTitle } from "@/components/ui/card";
import { OtpForm } from "@/features/auth/otp-form";

export const metadata: Metadata = { title: "大学メール認証" };

export default async function AuthPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const sp = await searchParams;
  const next = typeof sp.next === "string" ? sp.next : null;
  return (
    <div className="grid gap-6 md:grid-cols-[3fr_2fr]">
      <Card>
        <h1 className="mb-4 text-xl font-bold">大学メールアドレスで認証</h1>
        <OtpForm next={next} />
      </Card>
      <Card aria-labelledby="auth-privacy">
        <CardTitle as="h2" id="auth-privacy" className="text-base">
          メールアドレスの取り扱い
        </CardTitle>
        <ul className="mt-3 list-disc space-y-2 pl-5 text-sm text-ink-muted">
          <li>大学メールアドレスは、芝浦工業大学の関係者であることの確認（認証）にのみ使用します。</li>
          <li>投稿とメールアドレスを関連付けて保存しません。データベースにメールアドレスは保存されません。</li>
          <li>不正防止のため、メールアドレスを変換した短期的な識別情報（日替わりの鍵で計算し、鍵は最長48時間で消去）を使用します。</li>
          <li>認証コードの送信時には、メール送信事業者が送信先アドレスを処理します。</li>
          <li>大学のパスワードやSITRUS・ScombZ等のログイン情報は一切入力不要です。</li>
          <li>メール認証は所属の確認であり、履修の事実や成績の正しさを証明するものではありません。</li>
        </ul>
        <p className="mt-3 text-sm">
          <Link href="/legal/anonymity" className="text-accent underline">匿名性の仕組みと限界</Link>
        </p>
      </Card>
    </div>
  );
}
