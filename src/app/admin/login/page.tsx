import type { Metadata } from "next";
import Link from "next/link";
import { AdminLoginForm } from "@/features/admin/passkey-forms";

export const metadata: Metadata = { title: "管理者ログイン" };

export default function AdminLoginPage() {
  return (
    <main id="main" className="mx-auto w-full max-w-md flex-1 space-y-4 px-4 py-16">
      <h1 className="text-xl font-bold">管理者ログイン</h1>
      <p className="text-sm text-ink-muted">管理者はパスキーでのみログインできます。学生用の認証とは別の仕組みです。</p>
      <AdminLoginForm />
      <p className="text-xs text-ink-muted">
        初回登録は <Link href="/admin/enroll" className="underline">登録ページ</Link> から、運用者がCLIで発行したトークンを使って行います。
      </p>
    </main>
  );
}
