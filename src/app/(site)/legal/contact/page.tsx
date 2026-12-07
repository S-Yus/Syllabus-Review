import type { Metadata } from "next";
import Link from "next/link";
import { getEnv } from "@/lib/config/env";

export const metadata: Metadata = { title: "お問い合わせ" };
export const dynamic = "force-dynamic";

export default function ContactPage() {
  const contact = getEnv().OPERATOR_CONTACT;
  return (
    <>
      <h1 className="text-xl font-bold">お問い合わせ</h1>
      <p>本サービスは学生有志が運営する非公式サービスです。大学への問い合わせは受け付けておりません。</p>
      <ul>
        <li>投稿の削除依頼・権利侵害の申し立て：<Link href="/legal/takedown">削除依頼フォーム</Link></li>
        <li>不適切なレビュー：各レビューの「通報」ボタン</li>
        <li>その他の連絡先：{contact ? contact : "（運営者が公開前に設定します）"}</li>
      </ul>
      <p>お問い合わせに、大学のID・パスワード、成績画面、学籍番号を含めないでください。</p>
    </>
  );
}
