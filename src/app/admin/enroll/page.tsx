import type { Metadata } from "next";
import { AdminEnrollForm } from "@/features/admin/passkey-forms";

export const metadata: Metadata = { title: "管理者パスキー登録" };

export default function AdminEnrollPage() {
  return (
    <main id="main" className="mx-auto w-full max-w-md flex-1 space-y-4 px-4 py-16">
      <h1 className="text-xl font-bold">管理者パスキー登録</h1>
      <p className="text-sm text-ink-muted">公開の登録機能はありません。運用者が発行した登録トークンを入力してください。トークンはURLに含めないでください。</p>
      <AdminEnrollForm />
    </main>
  );
}
