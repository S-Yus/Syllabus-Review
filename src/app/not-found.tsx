import { StateMessage } from "@/components/state-message";

export default function NotFound() {
  return (
    <main id="main" className="mx-auto w-full max-w-3xl flex-1 px-4 py-12">
      <StateMessage state="empty" title="ページが見つかりません" action={{ href: "/", label: "トップへ戻る" }}>
        URLを確認してください。
      </StateMessage>
    </main>
  );
}
