import type { Metadata, Viewport } from "next";
import { connection } from "next/server";
import "./globals.css";

export const metadata: Metadata = {
  title: { default: "履修コンパス（非公式）", template: "%s | 履修コンパス（非公式）" },
  description: "芝浦工業大学の学生有志による非公式の講義情報データベース。大学公認サービスではありません。",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#ffffff" },
    { media: "(prefers-color-scheme: dark)", color: "#16181c" },
  ],
};

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  // CSP の nonce をリクエストごとに付与するため、全ページを動的レンダリングにする
  await connection();
  return (
    <html lang="ja">
      <body className="flex min-h-screen flex-col">
        <a href="#main" className="sr-only focus:not-sr-only focus:absolute focus:left-2 focus:top-2 focus:z-50 focus:rounded focus:bg-surface focus:p-2">
          本文へスキップ
        </a>
        {children}
      </body>
    </html>
  );
}
