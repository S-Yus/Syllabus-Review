import { BarChart3, Lock, Search, ShieldCheck, SquarePen } from "lucide-react";
import Link from "next/link";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardDescription, CardTitle } from "@/components/ui/card";
import { inputClass } from "@/components/ui/input";
import { peekSession } from "@/server/page-auth";

export const dynamic = "force-dynamic";

/** トップページ（認証前の訪問者に実際のレビュー内容は表示しない） */
export default async function HomePage() {
  const session = await peekSession();
  return (
    <div className="space-y-8">
      <section className="space-y-4 rounded-lg border border-border bg-surface p-6 sm:p-10">
        <p className="text-sm text-ink-muted">芝浦工業大学の学生有志による非公式の講義情報データベース</p>
        <h1 className="text-2xl font-bold leading-snug sm:text-3xl">履修登録を、経験とデータから。</h1>
        <p className="max-w-2xl text-ink-muted">
          実際に履修した学生が、授業形態・学習負荷・評価方法・試験形式・獲得成績を匿名で共有します。
          履修前に講義の実態を把握し、自分に合った科目選びに役立ててください。
        </p>
        <Alert variant="warn" title="大学公認サービスではありません">
          本サービスは芝浦工業大学およびその関連組織による運営・監修・承認を受けていません。掲載情報は利用者の自己申告に基づく参考情報です。
          履修登録の際は必ず大学の公式シラバスと最新の案内を確認してください。
        </Alert>
        <form action="/search" method="get" role="search" className="flex flex-col gap-2 sm:flex-row">
          <label htmlFor="top-q" className="sr-only">
            科目名・科目コード・担当教員名で検索
          </label>
          <input id="top-q" name="q" type="search" placeholder="科目名・科目コード・担当教員名" className={inputClass} maxLength={100} />
          <Button type="submit" className="sm:w-32">
            <Search className="size-4" aria-hidden />
            検索
          </Button>
        </form>
        <div className="flex flex-wrap gap-3">
          {session ? (
            <Button asChild variant="outline">
              <Link href="/search">
                <SquarePen className="size-4" aria-hidden />
                レビューを投稿する科目を探す
              </Link>
            </Button>
          ) : (
            <Button asChild>
              <Link href="/auth">大学メールアドレスで認証する</Link>
            </Button>
          )}
        </div>
        {!session && <p className="text-sm text-ink-muted">レビューの閲覧・投稿には大学メールアドレスによる認証が必要です。</p>}
      </section>

      <div className="grid gap-4 md:grid-cols-3">
        <Card>
          <CardTitle as="h2" className="flex items-center gap-2 text-base">
            <Lock className="size-4 text-accent" aria-hidden />
            匿名で投稿
          </CardTitle>
          <CardDescription>
            メールアドレスは認証にのみ使い、レビューと結び付けて保存しません。異なる科目への投稿を結び付ける恒久的なIDも作りません。
            <Link href="/legal/anonymity" className="ml-1 text-accent underline">仕組みと限界</Link>
          </CardDescription>
        </Card>
        <Card>
          <CardTitle as="h2" className="flex items-center gap-2 text-base">
            <BarChart3 className="size-4 text-accent" aria-hidden />
            事実と数値を重視
          </CardTitle>
          <CardDescription>
            星評価ではなく、出席確認・課題頻度・学習時間・評価方法などの観測可能な情報を集計します。データが少ない場合はその旨を明示します。
          </CardDescription>
        </Card>
        <Card>
          <CardTitle as="h2" className="flex items-center gap-2 text-base">
            <ShieldCheck className="size-4 text-accent" aria-hidden />
            自己申告データです
          </CardTitle>
          <CardDescription>
            GPA帯・獲得成績は自己申告であり、大学による確認済み情報ではありません。少数派の意見も尊重し、多数派と異なるだけで排除しません。
          </CardDescription>
        </Card>
      </div>
    </div>
  );
}
