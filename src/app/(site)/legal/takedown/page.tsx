import type { Metadata } from "next";
import { RightsRequestForm } from "@/features/moderation/components/rights-request-form";

export const metadata: Metadata = { title: "権利侵害・削除依頼" };

export default function TakedownPage() {
  return (
    <>
      <h1 className="text-xl font-bold">権利侵害・削除依頼</h1>
      <p>本サービス上の投稿により権利を侵害されたと考える方（教員の方を含む）は、以下のフォームからご連絡ください。大学メール認証は不要です。</p>
      <ul>
        <li>ご連絡いただいた連絡先は回答のためにのみ使用し、対応完了から90日後に削除します。</li>
        <li>個別のレビューを通報する場合は、各レビューの「通報」ボタンもご利用いただけます。</li>
        <li>投稿者を特定する情報は保持していないため、投稿者の開示には応じられません。</li>
      </ul>
      <RightsRequestForm />
    </>
  );
}
