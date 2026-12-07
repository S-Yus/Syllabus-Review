import type { Metadata } from "next";
import { ManageReview } from "@/features/reviews/components/manage-review";
import { requireStudentPage } from "@/server/page-auth";

export const metadata: Metadata = { title: "投稿の管理" };
export const dynamic = "force-dynamic";

export default async function ManagePage() {
  await requireStudentPage("/review/manage");
  return (
    <div className="space-y-4">
      <h1 className="text-xl font-bold">投稿の管理</h1>
      <p className="text-sm text-ink-muted">
        投稿時に表示されたレビューIDと管理用シークレットで、投稿の状態確認・編集・削除ができます。投稿履歴の一覧機能は、匿名性を守るため提供していません。
      </p>
      <ManageReview />
    </div>
  );
}
