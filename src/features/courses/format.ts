import { CAMPUS_LABELS, DAY_LABELS, SEMESTER_LABELS, labelOf } from "@/features/reviews/labels";

export function formatSchedules(s: { dayOfWeek: string; period: number | null }[]): string {
  if (s.length === 0) return "時間割未登録";
  return s
    .map((x) => (x.dayOfWeek === "UNSPECIFIED" ? "曜日・時限未定" : `${labelOf(DAY_LABELS, x.dayOfWeek)}${x.period ? `${x.period}限` : "（時限未定）"}`))
    .join("・");
}

export function formatOfferingLabel(o: { academicYear: number; semester: string; sectionCode: string; campus?: string }): string {
  return `${o.academicYear}年度 ${labelOf(SEMESTER_LABELS, o.semester)}${o.sectionCode && o.sectionCode !== "-" ? ` ${o.sectionCode}` : ""}${
    o.campus ? `（${labelOf(CAMPUS_LABELS, o.campus)}）` : ""
  }`;
}
