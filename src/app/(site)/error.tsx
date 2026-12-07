"use client";

import { StateMessage } from "@/components/state-message";
import { Button } from "@/components/ui/button";

export default function ErrorPage({ reset }: { error: Error; reset: () => void }) {
  // 内部例外の内容は表示しない
  return (
    <StateMessage state="error" action={<Button onClick={reset}>再読み込み</Button>}>
      ページを表示できませんでした。時間をおいて再度お試しください。
    </StateMessage>
  );
}
