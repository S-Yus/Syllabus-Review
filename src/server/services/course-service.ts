import { z } from "zod";
import { Campus, ClassFormat, DayOfWeek, Semester } from "@/generated/prisma/enums";
import { Errors } from "@/lib/errors";
import { getCourseWithOfferings, getOfferingDetail, listDepartments, searchCourses } from "@/server/repositories/course-repository";
import { statsSummary, toCourseSummary, toOfferingSummary } from "./dto";
import { getPublicCourseStatistics, getPublicOfferingStatistics } from "./statistics-service";

export const searchQuerySchema = z.object({
  q: z.string().trim().max(100).optional(),
  department: z.uuid().optional(),
  year: z.coerce.number().int().min(1949).max(2200).optional(),
  semester: z.enum(Semester).optional(),
  day: z.enum(DayOfWeek).optional(),
  period: z.coerce.number().int().min(1).max(10).optional(),
  campus: z.enum(Campus).optional(),
  format: z.enum(ClassFormat).optional(),
  page: z.coerce.number().int().min(1).max(1000).default(1),
  pageSize: z.coerce.number().int().min(1).max(50).default(20),
});
export type SearchQuery = z.output<typeof searchQuerySchema>;

export function parseSearchParams(params: URLSearchParams | Record<string, string | string[] | undefined>): SearchQuery {
  const obj: Record<string, string> = {};
  if (params instanceof URLSearchParams) {
    for (const [k, v] of params) if (v !== "") obj[k] = v;
  } else {
    for (const [k, v] of Object.entries(params)) {
      const val = Array.isArray(v) ? v[0] : v;
      if (val !== undefined && val !== "") obj[k] = val;
    }
  }
  const parsed = searchQuerySchema.safeParse(obj);
  if (!parsed.success) throw Errors.validation(parsed.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })));
  return parsed.data;
}

export async function search(q: SearchQuery) {
  const { total, rows } = await searchCourses({
    q: q.q,
    departmentId: q.department,
    year: q.year,
    semester: q.semester,
    day: q.day,
    period: q.period,
    campus: q.campus,
    format: q.format,
    page: q.page,
    pageSize: q.pageSize,
  });
  return {
    total,
    page: q.page,
    pageSize: q.pageSize,
    totalPages: Math.ceil(total / q.pageSize),
    items: rows.map((c) => {
      const latest = c.offerings[0];
      return {
        course: toCourseSummary(c),
        latestOffering: latest ? toOfferingSummary(latest) : null,
        latestYear: latest?.academicYear ?? null,
        instructors: Array.from(new Set(c.offerings.flatMap((o) => o.instructors.map((i) => i.instructor.displayName)))),
        semesters: Array.from(new Set(c.offerings.map((o) => o.semester))),
        // レビュー 0 件は「評価 0 点」ではなく「レビューなし」として扱う
        stats: statsSummary(c.statistics[0]?.payload),
      };
    }),
  };
}

export async function getCourse(courseId: string) {
  const c = await getCourseWithOfferings(courseId);
  if (!c) throw Errors.notFound("科目");
  return {
    course: toCourseSummary(c),
    offerings: c.offerings.map(toOfferingSummary),
    crossYearStatistics: await getPublicCourseStatistics(c.id),
  };
}

export async function getOffering(offeringId: string) {
  const o = await getOfferingDetail(offeringId);
  if (!o) throw Errors.notFound("開講クラス");
  return { course: toCourseSummary(o.course), offering: toOfferingSummary(o) };
}

export async function getOfferingStatistics(offeringId: string) {
  const o = await getOfferingDetail(offeringId);
  if (!o) throw Errors.notFound("開講クラス");
  return { statistics: await getPublicOfferingStatistics(offeringId) };
}

export { listDepartments };
