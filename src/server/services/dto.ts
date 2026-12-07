import type { PublicStatisticsPayload } from "@/features/statistics/public";
import { dateOnly } from "@/lib/dates";

/**
 * 公開 DTO。ORM の結果をそのまま返さず、公開してよいフィールドのみを明示的に選ぶ。
 */

type InstructorLink = { instructor: { id: string; displayName: string; sourceUrl: string | null } };
type ScheduleRow = { dayOfWeek: string; period: number | null; note: string | null };

export interface OfferingSummaryDto {
  id: string;
  academicYear: number;
  semester: string;
  sectionCode: string;
  campus: string;
  officialFormat: string | null;
  instructors: { id: string; displayName: string }[];
  schedules: { dayOfWeek: string; period: number | null; note: string | null }[];
  metadataStatus: string;
  syllabusUrl: string | null;
  startDate: string;
  endDate: string;
  gradeReleaseDate: string | null;
  gradingScheme: string;
  changeFlags: string[];
  excludeFromCrossYear: boolean;
  officialAssessmentWeights: Record<string, number> | null;
}

export function toOfferingSummary(o: {
  id: string;
  academicYear: number;
  semester: string;
  sectionCode: string;
  campus: string;
  officialFormat: string | null;
  metadataStatus: string;
  syllabusUrl: string | null;
  startDate: Date;
  endDate: Date;
  gradeReleaseDate: Date | null;
  gradingScheme: string;
  instructors: InstructorLink[];
  schedules: ScheduleRow[];
  metadata?: { changeFlags: string[]; excludeFromCrossYear: boolean; officialAssessmentWeights: unknown } | null;
}): OfferingSummaryDto {
  return {
    id: o.id,
    academicYear: o.academicYear,
    semester: o.semester,
    sectionCode: o.sectionCode,
    campus: o.campus,
    officialFormat: o.officialFormat,
    instructors: o.instructors.map((i) => ({ id: i.instructor.id, displayName: i.instructor.displayName })),
    schedules: o.schedules.map((s) => ({ dayOfWeek: s.dayOfWeek, period: s.period, note: s.note })),
    metadataStatus: o.metadataStatus,
    syllabusUrl: safeOfficialUrl(o.syllabusUrl),
    startDate: dateOnly(o.startDate)!,
    endDate: dateOnly(o.endDate)!,
    gradeReleaseDate: dateOnly(o.gradeReleaseDate),
    gradingScheme: o.gradingScheme,
    changeFlags: o.metadata?.changeFlags ?? [],
    excludeFromCrossYear: o.metadata?.excludeFromCrossYear ?? false,
    officialAssessmentWeights: (o.metadata?.officialAssessmentWeights as Record<string, number> | null) ?? null,
  };
}

/** 公式参照先として表示してよい URL（https かつ許可ドメインのみ） */
export const OFFICIAL_URL_HOSTS = ["syllabus.sic.shibaura-it.ac.jp", "www.shibaura-it.ac.jp", "web.sic.shibaura-it.ac.jp"];
export function safeOfficialUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    const u = new URL(url);
    if (u.protocol !== "https:") return null;
    if (!OFFICIAL_URL_HOSTS.includes(u.hostname)) return null;
    return u.toString();
  } catch {
    return null;
  }
}

export interface CourseSummaryDto {
  id: string;
  courseCode: string;
  nameJa: string;
  nameEn: string | null;
  credits: number;
  courseType: string;
  department: { id: string; facultyName: string; departmentName: string };
  sourceUrl: string | null;
}

export function toCourseSummary(c: {
  id: string;
  courseCode: string;
  nameJa: string;
  nameEn: string | null;
  credits: { toString(): string } | number;
  courseType: string;
  sourceUrl: string | null;
  department: { id: string; facultyName: string; departmentName: string };
}): CourseSummaryDto {
  return {
    id: c.id,
    courseCode: c.courseCode,
    nameJa: c.nameJa,
    nameEn: c.nameEn,
    credits: Number(c.credits.toString()),
    courseType: c.courseType,
    department: { id: c.department.id, facultyName: c.department.facultyName, departmentName: c.department.departmentName },
    sourceUrl: safeOfficialUrl(c.sourceUrl),
  };
}

/** 検索結果に載せる集計サマリ（公開スナップショットから抜粋） */
export function statsSummary(payload: unknown) {
  const p = payload as PublicStatisticsPayload | null | undefined;
  if (!p) return { available: false as const, completenessLabel: "NOT_AVAILABLE", completenessText: "算出不可", reviewCountBand: "レビューなし" };
  return {
    available: p.overall.available,
    difficulty: p.overall.difficulty?.mean ?? null,
    workload: p.overall.workload?.mean ?? null,
    reviewCountBand: p.overall.reviewCountBand,
    completenessLabel: p.completeness.label,
    completenessText: p.completeness.labelText,
  };
}

/**
 * 個別レビューの公開 DTO。
 * 投稿者の GPA 帯・獲得成績・正確な投稿日時・セッション情報・内部スコア・他科目の投稿情報を含めない。
 */
export interface PublicReviewDto {
  id: string;
  academicYear: number;
  observedFormat: string;
  attendanceFrequency: string;
  attendanceMethods: string[];
  attendanceRequired: string;
  weeklyStudyTime: string;
  assignmentFrequency: string;
  assignmentTime: string;
  groupWorkFrequency: string;
  assessmentMethods: string[];
  midtermExam: string;
  finalExam: string;
  examFormats: string[];
  midtermMaterialPolicy: string;
  finalMaterialPolicy: string;
  perceivedDifficulty: number | null;
  workloadRating: number | null;
  evaluationClarity: number | null;
  comment: string | null;
  /** 希少な回答のため非表示にした項目 */
  maskedFields: string[];
}

export const MASKABLE_SINGLE_FIELDS = [
  "observedFormat",
  "attendanceFrequency",
  "attendanceRequired",
  "weeklyStudyTime",
  "assignmentFrequency",
  "assignmentTime",
  "groupWorkFrequency",
  "midtermExam",
  "finalExam",
  "midtermMaterialPolicy",
  "finalMaterialPolicy",
] as const;
