import { StateMessage } from "@/components/state-message";

export default function RestrictedPage() {
  return (
    <StateMessage state="forbidden" title="この機能は現在利用できません" action={{ href: "/", label: "トップへ戻る" }}>
      レビューの閲覧・投稿は、学生用の大学メールアドレスの形式が確認された場合にのみ利用できます。
      学生用メールアドレスの形式が公式資料で確認できるまで、学生限定機能を停止している可能性があります。
    </StateMessage>
  );
}
