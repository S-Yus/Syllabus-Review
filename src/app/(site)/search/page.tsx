import type { Metadata } from "next";
import Link from "next/link";
import { StateMessage } from "@/components/state-message";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input, Label, Select } from "@/components/ui/input";
import { formatSchedules } from "@/features/courses/format";
import {
  CAMPUS_LABELS,
  CLASS_FORMAT_LABELS,
  COURSE_TYPE_LABELS,
  DAY_LABELS,
  DIFFICULTY_LABELS,
  SEMESTER_LABELS,
  WORKLOAD_LABELS,
  labelOf,
} from "@/features/reviews/labels";
import { AppError } from "@/lib/errors";
import { requireStudentPage } from "@/server/page-auth";
import { listDepartments, parseSearchParams, search } from "@/server/services/course-service";

export const metadata: Metadata = { title: "科目検索" };
export const dynamic = "force-dynamic";

type SP = Record<string, string | string[] | undefined>;

function ratingText(v: number | null | undefined, labels: Record<number, string>) {
  if (v === null || v === undefined) return "データ不足";
  return `${v.toFixed(1)}（${labels[Math.round(v)] ?? ""}）`;
}

export default async function SearchPage({ searchParams }: { searchParams: Promise<SP> }) {
  const sp = await searchParams;
  await requireStudentPage("/search");
  let query;
  try {
    query = parseSearchParams(sp);
  } catch (e) {
    if (e instanceof AppError) return <StateMessage state="error" title="検索条件が正しくありません" action={{ href: "/search", label: "条件をリセット" }} />;
    throw e;
  }
  const [departments, result] = await Promise.all([listDepartments(), search(query)]);
  const v = (k: string) => (typeof sp[k] === "string" ? (sp[k] as string) : "");
  const pageHref = (p: number) => {
    const u = new URLSearchParams();
    for (const [k, val] of Object.entries(sp)) if (typeof val === "string" && val && k !== "page") u.set(k, val);
    u.set("page", String(p));
    return `/search?${u.toString()}`;
  };

  return (
    <div className="space-y-6">
      <h1 className="text-xl font-bold">科目検索</h1>
      <Card>
        <form method="get" role="search" className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <div className="space-y-1 sm:col-span-2">
            <Label htmlFor="q">科目名・科目コード・担当教員名</Label>
            <Input id="q" name="q" type="search" defaultValue={v("q")} maxLength={100} />
          </div>
          <div className="space-y-1 sm:col-span-2">
            <Label htmlFor="department">学部・学科・課程</Label>
            <Select id="department" name="department" defaultValue={v("department")}>
              <option value="">すべて</option>
              {departments.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.facultyName} {d.departmentName}
                </option>
              ))}
            </Select>
          </div>
          <div className="space-y-1">
            <Label htmlFor="year">開講年度</Label>
            <Input id="year" name="year" type="number" inputMode="numeric" min={2000} max={2100} defaultValue={v("year")} />
          </div>
          <div className="space-y-1">
            <Label htmlFor="semester">学期</Label>
            <Select id="semester" name="semester" defaultValue={v("semester")}>
              <option value="">すべて</option>
              {Object.entries(SEMESTER_LABELS).map(([k, l]) => (
                <option key={k} value={k}>{l}</option>
              ))}
            </Select>
          </div>
          <div className="space-y-1">
            <Label htmlFor="day">曜日</Label>
            <Select id="day" name="day" defaultValue={v("day")}>
              <option value="">すべて</option>
              {Object.entries(DAY_LABELS).map(([k, l]) => (
                <option key={k} value={k}>{l}</option>
              ))}
            </Select>
          </div>
          <div className="space-y-1">
            <Label htmlFor="period">時限</Label>
            <Select id="period" name="period" defaultValue={v("period")}>
              <option value="">すべて</option>
              {[1, 2, 3, 4, 5, 6, 7].map((p) => (
                <option key={p} value={p}>{p}限</option>
              ))}
            </Select>
          </div>
          <div className="space-y-1">
            <Label htmlFor="campus">キャンパス</Label>
            <Select id="campus" name="campus" defaultValue={v("campus")}>
              <option value="">すべて</option>
              {Object.entries(CAMPUS_LABELS).map(([k, l]) => (
                <option key={k} value={k}>{l}</option>
              ))}
            </Select>
          </div>
          <div className="space-y-1">
            <Label htmlFor="format">授業形態（公式）</Label>
            <Select id="format" name="format" defaultValue={v("format")}>
              <option value="">すべて</option>
              {Object.entries(CLASS_FORMAT_LABELS)
                .filter(([k]) => k !== "UNKNOWN")
                .map(([k, l]) => (
                  <option key={k} value={k}>{l}</option>
                ))}
            </Select>
          </div>
          <div className="flex items-end gap-2 sm:col-span-2">
            <Button type="submit">検索</Button>
            <Button asChild variant="ghost">
              <Link href="/search">条件をクリア</Link>
            </Button>
          </div>
        </form>
      </Card>

      <p className="text-sm text-ink-muted" aria-live="polite">
        {result.total}件の科目（科目コード順）。レビューがない科目も表示しています。
      </p>

      {result.items.length === 0 ? (
        <StateMessage state="empty" title="該当する科目がありません" />
      ) : (
        <ul className="space-y-3">
          {result.items.map((item) => (
            <li key={item.course.id}>
              <Card className="space-y-2">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <h2 className="text-base font-semibold">
                    <Link href={`/courses/${item.course.id}`} className="text-accent underline-offset-4 hover:underline">
                      {item.course.nameJa}
                    </Link>
                  </h2>
                  <span className="font-mono text-xs text-ink-muted">{item.course.courseCode}</span>
                </div>
                <p className="text-sm text-ink-muted">
                  {item.course.department.facultyName} {item.course.department.departmentName}・{labelOf(COURSE_TYPE_LABELS, item.course.courseType)}・
                  {item.course.credits}単位
                </p>
                <p className="text-sm">
                  担当：{item.instructors.join("、") || "未登録"}／{item.semesters.map((s) => labelOf(SEMESTER_LABELS, s)).join("・")}
                  {item.latestOffering ? `／${formatSchedules(item.latestOffering.schedules)}` : ""}
                </p>
                <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-sm sm:grid-cols-5">
                  <div>
                    <dt className="text-xs text-ink-muted">難易度</dt>
                    <dd>{item.stats.available ? ratingText(item.stats.difficulty, DIFFICULTY_LABELS) : "データ不足"}</dd>
                  </div>
                  <div>
                    <dt className="text-xs text-ink-muted">学習負荷</dt>
                    <dd>{item.stats.available ? ratingText(item.stats.workload, WORKLOAD_LABELS) : "データ不足"}</dd>
                  </div>
                  <div>
                    <dt className="text-xs text-ink-muted">レビュー件数</dt>
                    <dd>{item.stats.reviewCountBand}</dd>
                  </div>
                  <div>
                    <dt className="text-xs text-ink-muted">データ充実度</dt>
                    <dd>
                      <Badge variant="outline">{item.stats.completenessText}</Badge>
                    </dd>
                  </div>
                  <div>
                    <dt className="text-xs text-ink-muted">最新対象年度</dt>
                    <dd>{item.latestYear ? `${item.latestYear}年度` : "—"}</dd>
                  </div>
                </dl>
              </Card>
            </li>
          ))}
        </ul>
      )}

      {result.totalPages > 1 && (
        <nav aria-label="ページ送り" className="flex items-center justify-center gap-2">
          {query.page > 1 && (
            <Button asChild variant="outline" size="sm">
              <Link href={pageHref(query.page - 1)}>前へ</Link>
            </Button>
          )}
          <span className="text-sm text-ink-muted">
            {query.page} / {result.totalPages}
          </span>
          {query.page < result.totalPages && (
            <Button asChild variant="outline" size="sm">
              <Link href={pageHref(query.page + 1)}>次へ</Link>
            </Button>
          )}
        </nav>
      )}
    </div>
  );
}
