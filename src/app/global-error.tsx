"use client";

export default function GlobalError({ reset }: { error: Error; reset: () => void }) {
  return (
    <html lang="ja">
      <body style={{ fontFamily: "system-ui, sans-serif", padding: 24 }}>
        <h1>エラーが発生しました</h1>
        <p>時間をおいて再度お試しください。</p>
        <button type="button" onClick={reset}>再読み込み</button>
      </body>
    </html>
  );
}
