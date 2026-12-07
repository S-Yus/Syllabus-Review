import type { Metadata } from "next";
import { StateMessage } from "@/components/state-message";
import { formatOfferingLabel, formatSchedules } from "@/features/courses/format";
import { ReviewForm } from "@/features/reviews/components/review-form";
import { AppError } from "@/lib/errors";
import { requireUuid } from "@/server/http/params";
import { requireStudentPage } from "@/server/page-auth";
import { isSubmissionsPaused } from "@/server/repositories/settings-repository";
import { getOffering } from "@/server/services/course-service";

export const metadata: Metadata = { title: "レビューを投稿" };
export const dynamic = "force-dynamic";

export default async function NewReviewPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const sp = await searchParams;
  const offeringParam = typeof sp.offering === "string" ? sp.offering : "";
  await requireStudentPage(`/review/new?offering=${encodeURIComponent(offeringParam)}`);
  if (await isSubmissionsPaused()) return <StateMessage state="maintenance">現在、レビュー投稿を一時停止しています。</StateMessage>;
  let data;
  try {
    data = await getOffering(requireUuid(offeringParam, "開講クラス"));
  } catch (e) {
    if (e instanceof AppError) {
      return <StateMessage state="empty" title="開講クラスが見つかりません" action={{ href: "/search", label: "科目を検索する" }} />;
    }
    throw e;
  }
  const { course, offering } = data;
  if (offering.startDate > new Date().toISOString().slice(0, 10)) {
    return <StateMessage state="forbidden" title="まだ開講していない講義です">開講後にレビューを投稿できます。</StateMessage>;
  }
  return (
    <div className="space-y-4">
      <h1 className="text-xl font-bold">レビューを投稿</h1>
      <p className="text-sm text-ink-muted">回答できない質問には「不明」を選べます。所要時間の目安は3〜5分です。</p>
      <ReviewForm
        mode="create"
        context={{
          offeringId: offering.id,
          courseId: course.id,
          courseName: course.nameJa,
          courseCode: course.courseCode,
          offeringLabel: formatOfferingLabel(offering),
          instructors: offering.instructors.map((i) => i.displayName).join("、") || "未登録",
          schedule: formatSchedules(offering.schedules),
          gradingScheme: offering.gradingScheme,
        }}
      />
    </div>
  );
}
