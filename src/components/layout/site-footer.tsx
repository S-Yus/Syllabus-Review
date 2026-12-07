import Link from "next/link";

export const DISCLAIMER =
  "本サービスは学生有志による非公式サービスであり、芝浦工業大学およびその関連組織による運営・監修・承認を受けたものではありません。掲載情報は利用者の自己申告に基づく参考情報であり、正確性、完全性、最新性、成績取得等を保証するものではありません。履修登録に際しては大学の公式シラバスおよび最新の案内をご確認ください。";

export function SiteFooter() {
  return (
    <footer className="mt-12 border-t border-border bg-surface">
      <div className="mx-auto max-w-5xl space-y-3 px-4 py-6 text-xs text-ink-muted">
        <p>{DISCLAIMER}</p>
        <nav aria-label="規約とポリシー" className="flex flex-wrap gap-x-4 gap-y-2">
          <Link href="/legal/terms" className="underline underline-offset-4">利用規約</Link>
          <Link href="/legal/privacy" className="underline underline-offset-4">プライバシーポリシー</Link>
          <Link href="/legal/guidelines" className="underline underline-offset-4">投稿ガイドライン</Link>
          <Link href="/legal/anonymity" className="underline underline-offset-4">匿名性の仕組みと限界</Link>
          <Link href="/legal/takedown" className="underline underline-offset-4">権利侵害・削除依頼</Link>
          <Link href="/legal/contact" className="underline underline-offset-4">お問い合わせ</Link>
        </nav>
      </div>
    </footer>
  );
}
