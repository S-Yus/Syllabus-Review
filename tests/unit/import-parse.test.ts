import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { CSV_COLUMNS, parseCsv } from "@/server/import/courses-import";

const header = CSV_COLUMNS.join(",");
const row = (o: Partial<Record<(typeof CSV_COLUMNS)[number], string>> = {}) => {
  const base: Record<string, string> = {
    department_code: "DEMO-X",
    faculty_name: "架空学部",
    department_name: "架空学科",
    department_valid_from_year: "2020",
    course_code: "XX100",
    name_ja: "架空科目",
    name_en: "",
    credits: "2",
    course_type: "LECTURE",
    academic_year: "2025",
    semester: "SPRING",
    section_code: "",
    campus: "OMIYA",
    official_format: "IN_PERSON",
    start_date: "2025-04-10",
    end_date: "2025-07-31",
    grade_release_date: "2025-09-10",
    grading_scheme: "",
    syllabus_url: "",
    instructors: "demo-1:架空 太郎",
    schedules: "MON:1",
    ...o,
  };
  return CSV_COLUMNS.map((c) => {
    const v = base[c] ?? "";
    return /[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
  }).join(",");
};

describe("科目マスタ CSV の検証", () => {
  it("サンプル CSV はエラーなし", () => {
    const r = parseCsv(readFileSync("prisma/seed-data/courses.sample.csv", "utf8"));
    expect(r.errors).toEqual([]);
    expect(r.rows.length).toBeGreaterThan(10);
  });

  it("正常な行を解析し、既定値を補う", () => {
    const r = parseCsv(`${header}\n${row()}\n`);
    expect(r.errors).toEqual([]);
    expect(r.rows[0]!.row.section_code).toBe("-");
    expect(r.rows[0]!.row.grading_scheme).toBe("UNDERGRADUATE_SABCDF");
    expect(r.rows[0]!.row.schedules).toEqual([{ dayOfWeek: "MON", period: 1 }]);
  });

  it("エラーに行番号を付ける", () => {
    const r = parseCsv(`${header}\n${row()}\n${row({ course_code: "XX101", credits: "abc" })}\n`);
    expect(r.errors[0]!.line).toBe(3);
  });

  it("開講クラスの重複を検出", () => {
    const r = parseCsv(`${header}\n${row()}\n${row()}\n`);
    expect(r.errors.some((e) => e.line === 3 && /重複/.test(e.message))).toBe(true);
  });

  it("同一 external_key に異なる表示名があればエラー（自動統合しない）", () => {
    const r = parseCsv(`${header}\n${row()}\n${row({ course_code: "XX101", instructors: "demo-1:架空 次郎" })}\n`);
    expect(r.errors.some((e) => /表示名/.test(e.message))).toBe(true);
  });

  it("公式シラバス以外の URL を拒否", () => {
    expect(parseCsv(`${header}\n${row({ syllabus_url: "https://evil.example.com/x" })}\n`).errors.length).toBe(1);
    expect(parseCsv(`${header}\n${row({ syllabus_url: "http://syllabus.sic.shibaura-it.ac.jp/x" })}\n`).errors.length).toBe(1);
    expect(parseCsv(`${header}\n${row({ syllabus_url: "https://syllabus.sic.shibaura-it.ac.jp/x" })}\n`).errors).toEqual([]);
  });

  it("日付の前後関係と列の過不足を検証", () => {
    expect(parseCsv(`${header}\n${row({ end_date: "2025-03-01" })}\n`).errors.length).toBeGreaterThan(0);
    expect(parseCsv(`department_code\nX\n`).errors[0]!.line).toBe(1);
  });
});
