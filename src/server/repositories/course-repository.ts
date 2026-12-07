import type { Prisma } from "@/generated/prisma/client";
import { getDb } from "@/server/db/client";

export interface CourseSearchParams {
  q?: string;
  departmentId?: string;
  year?: number;
  semester?: string;
  day?: string;
  period?: number;
  campus?: string;
  format?: string;
  page: number;
  pageSize: number;
}

/** 科目検索（パラメータ化クエリのみ。LIKE のワイルドカードはエスケープ） */
export async function searchCourses(p: CourseSearchParams) {
  const db = getDb();
  const offeringFilter: Prisma.CourseOfferingWhereInput = {};
  if (p.year) offeringFilter.academicYear = p.year;
  if (p.semester) offeringFilter.semester = p.semester as Prisma.CourseOfferingWhereInput["semester"];
  if (p.campus) offeringFilter.campus = p.campus as Prisma.CourseOfferingWhereInput["campus"];
  if (p.format) offeringFilter.officialFormat = p.format as Prisma.CourseOfferingWhereInput["officialFormat"];
  if (p.day || p.period) {
    offeringFilter.schedules = {
      some: {
        ...(p.day ? { dayOfWeek: p.day as Prisma.OfferingScheduleWhereInput["dayOfWeek"] } : {}),
        ...(p.period ? { period: p.period } : {}),
      },
    };
  }
  const where: Prisma.CourseWhereInput = { isActive: true };
  if (p.departmentId) where.departmentId = p.departmentId;
  if (Object.keys(offeringFilter).length > 0) where.offerings = { some: offeringFilter };
  // Prisma の contains は LIKE のワイルドカード（% _）をエスケープしないため、利用者の入力を文字どおりに扱う
  const q = p.q?.trim().replace(/[\\%_]/g, (c) => `\\${c}`);
  if (q) {
    where.OR = [
      { nameJa: { contains: q, mode: "insensitive" } },
      { nameEn: { contains: q, mode: "insensitive" } },
      { courseCode: { contains: q, mode: "insensitive" } },
      { offerings: { some: { instructors: { some: { instructor: { displayName: { contains: q, mode: "insensitive" } } } } } } },
    ];
  }
  const [total, rows] = await Promise.all([
    db.course.count({ where }),
    db.course.findMany({
      where,
      orderBy: [{ courseCode: "asc" }, { nameJa: "asc" }],
      skip: (p.page - 1) * p.pageSize,
      take: p.pageSize,
      include: {
        department: true,
        offerings: {
          where: Object.keys(offeringFilter).length > 0 ? offeringFilter : undefined,
          orderBy: [{ academicYear: "desc" }, { semester: "asc" }],
          take: 3,
          include: { instructors: { include: { instructor: true } }, schedules: true },
        },
        statistics: { where: { layer: "PUBLIC", scope: "COURSE_CROSS_YEAR" }, take: 1 },
      },
    }),
  ]);
  return { total, rows };
}

export async function getCourseWithOfferings(courseId: string) {
  return getDb().course.findFirst({
    where: { id: courseId, isActive: true },
    include: {
      department: true,
      offerings: {
        orderBy: [{ academicYear: "desc" }, { semester: "asc" }, { sectionCode: "asc" }],
        include: {
          instructors: { include: { instructor: true } },
          schedules: { orderBy: [{ dayOfWeek: "asc" }, { period: "asc" }] },
          metadata: true,
        },
      },
      statistics: { where: { layer: "PUBLIC", scope: "COURSE_CROSS_YEAR" }, take: 1 },
    },
  });
}

export async function getOfferingDetail(offeringId: string) {
  return getDb().courseOffering.findUnique({
    where: { id: offeringId },
    include: {
      course: { include: { department: true } },
      instructors: { include: { instructor: true } },
      schedules: { orderBy: [{ dayOfWeek: "asc" }, { period: "asc" }] },
      metadata: true,
    },
  });
}

export async function listDepartments() {
  return getDb().department.findMany({ where: { isActive: true }, orderBy: [{ facultyName: "asc" }, { departmentName: "asc" }] });
}
