import { createHash } from "node:crypto";
import { parse } from "csv-parse/sync";
import { z } from "zod";
import { Campus, ClassFormat, CourseType, DayOfWeek, GradingScheme, Semester } from "@/generated/prisma/enums";
import type { Prisma } from "@/generated/prisma/client";
import { getDb } from "@/server/db/client";

/**
 * 科目マスタ CSV インポート。
 *
 * - 1 行 = 1 開講クラス（学科・科目・教員・時間割を非正規化して記述）
 * - 既定は dry-run。--apply で 1 トランザクションとして適用し、変更履歴（before/after）を保存する。
 * - 自然キー：学科(code, valid_from_year) / 科目(course_code, 学科) / 教員(external_key) / 開講(科目, 年度, 学期, クラス)
 * - 科目名・教員名による自動統合は行わない。同一科目コードが別学科に存在する場合は警告のみ出し、別科目として扱う。
 * - CSV に存在しないレコードは削除しない（誤削除防止）。
 */

export const CSV_COLUMNS = [
  "department_code",
  "faculty_name",
  "department_name",
  "department_valid_from_year",
  "course_code",
  "name_ja",
  "name_en",
  "credits",
  "course_type",
  "academic_year",
  "semester",
  "section_code",
  "campus",
  "official_format",
  "start_date",
  "end_date",
  "grade_release_date",
  "grading_scheme",
  "syllabus_url",
  "instructors",
  "schedules",
] as const;

const SYLLABUS_HOST = "syllabus.sic.shibaura-it.ac.jp";
const emptyToNull = (v: unknown) => (typeof v === "string" && v.trim() === "" ? null : v);
const isoDate = z.iso.date();

const instructorSchema = z.object({
  externalKey: z.string().regex(/^[A-Za-z0-9_.-]{1,64}$/, "external_key は英数字・._- の1〜64文字"),
  displayName: z.string().trim().min(1).max(100),
});
const scheduleSchema = z.object({ dayOfWeek: z.enum(DayOfWeek), period: z.number().int().min(1).max(10).nullable() });

export const rowSchema = z
  .object({
    department_code: z.string().trim().min(1).max(32),
    faculty_name: z.string().trim().min(1).max(100),
    department_name: z.string().trim().min(1).max(100),
    department_valid_from_year: z.coerce.number().int().min(1990).max(2100),
    course_code: z.string().trim().regex(/^[A-Za-z0-9-]{1,32}$/, "科目コードは英数字とハイフンのみ"),
    name_ja: z.string().trim().min(1).max(200),
    name_en: z.preprocess(emptyToNull, z.string().trim().max(200).nullable()),
    credits: z.coerce.number().min(0).max(30).multipleOf(0.5),
    course_type: z.enum(CourseType),
    academic_year: z.coerce.number().int().min(2000).max(2100),
    semester: z.enum(Semester),
    section_code: z.preprocess((v) => (typeof v === "string" && v.trim() === "" ? "-" : v), z.string().trim().max(32)),
    campus: z.enum(Campus),
    official_format: z.preprocess(emptyToNull, z.enum(ClassFormat).nullable()),
    start_date: isoDate,
    end_date: isoDate,
    grade_release_date: z.preprocess(emptyToNull, isoDate.nullable()),
    grading_scheme: z.preprocess((v) => emptyToNull(v) ?? "UNDERGRADUATE_SABCDF", z.enum(GradingScheme)),
    syllabus_url: z.preprocess(
      emptyToNull,
      z
        .url()
        .refine((u) => {
          const p = new URL(u);
          return p.protocol === "https:" && p.hostname === SYLLABUS_HOST;
        }, `公式シラバス（https://${SYLLABUS_HOST}）のURLのみ`)
        .nullable(),
    ),
    instructors: z.string().transform((s, ctx) => {
      const out: z.infer<typeof instructorSchema>[] = [];
      for (const part of s.split("|").map((x) => x.trim()).filter(Boolean)) {
        const idx = part.indexOf(":");
        const r = instructorSchema.safeParse({ externalKey: part.slice(0, idx), displayName: part.slice(idx + 1) });
        if (idx < 1 || !r.success) {
          ctx.addIssue({ code: "custom", message: `教員の書式が不正です（external_key:表示名）: ${part}` });
          return z.NEVER;
        }
        out.push(r.data);
      }
      return out;
    }),
    schedules: z.string().transform((s, ctx) => {
      const out: z.infer<typeof scheduleSchema>[] = [];
      for (const part of s.split("|").map((x) => x.trim()).filter(Boolean)) {
        const [d, p] = part.split(":");
        const r = scheduleSchema.safeParse({ dayOfWeek: d, period: p ? Number(p) : null });
        if (!r.success) {
          ctx.addIssue({ code: "custom", message: `時間割の書式が不正です（MON:1 または UNSPECIFIED:）: ${part}` });
          return z.NEVER;
        }
        out.push(r.data);
      }
      return out;
    }),
  })
  .strict()
  .refine((r) => r.end_date >= r.start_date, { message: "end_date は start_date 以降", path: ["end_date"] })
  .refine((r) => !r.grade_release_date || r.grade_release_date >= r.end_date, { message: "grade_release_date は end_date 以降", path: ["grade_release_date"] });

export type ImportRow = z.output<typeof rowSchema>;

export interface RowError {
  line: number;
  message: string;
}

export interface ParsedFile {
  sha256: string;
  rows: { line: number; row: ImportRow }[];
  errors: RowError[];
}

export function parseCsv(content: string): ParsedFile {
  const sha256 = createHash("sha256").update(content).digest("hex");
  const errors: RowError[] = [];
  let records: string[][];
  try {
    records = parse(content.replace(/^﻿/, ""), { relax_column_count: false, skip_empty_lines: true, trim: false }) as string[][];
  } catch (e) {
    return { sha256, rows: [], errors: [{ line: 0, message: `CSV の解析に失敗しました: ${(e as Error).message}` }] };
  }
  const [header, ...body] = records;
  if (!header) return { sha256, rows: [], errors: [{ line: 1, message: "ヘッダー行がありません" }] };
  const missing = CSV_COLUMNS.filter((c) => !header.includes(c));
  const extra = header.filter((c) => !(CSV_COLUMNS as readonly string[]).includes(c));
  if (missing.length || extra.length) {
    return { sha256, rows: [], errors: [{ line: 1, message: `列が一致しません。不足: [${missing.join(", ")}] 余分: [${extra.join(", ")}]` }] };
  }
  const rows: ParsedFile["rows"] = [];
  const seen = new Map<string, number>();
  body.forEach((rec, i) => {
    const line = i + 2;
    const obj = Object.fromEntries(header.map((h, j) => [h, rec[j] ?? ""]));
    const r = rowSchema.safeParse(obj);
    if (!r.success) {
      for (const iss of r.error.issues) errors.push({ line, message: `${iss.path.join(".") || "row"}: ${iss.message}` });
      return;
    }
    const key = offeringNaturalKey(r.data);
    const dup = seen.get(key);
    if (dup) {
      errors.push({ line, message: `開講クラスが重複しています（${dup}行目と同一: ${key}）` });
      return;
    }
    seen.set(key, line);
    rows.push({ line, row: r.data });
  });
  // 同一 external_key に異なる表示名が与えられていないか（同姓同名の誤統合・表記揺れの検出）
  const names = new Map<string, { name: string; line: number }>();
  for (const { line, row } of rows) {
    for (const ins of row.instructors) {
      const prev = names.get(ins.externalKey);
      if (prev && prev.name !== ins.displayName) {
        errors.push({ line, message: `教員 ${ins.externalKey} の表示名が ${prev.line}行目と異なります（${prev.name} / ${ins.displayName}）` });
      } else names.set(ins.externalKey, { name: ins.displayName, line });
    }
  }
  return { sha256, rows, errors };
}

const offeringNaturalKey = (r: ImportRow) => `${r.department_code}@${r.department_valid_from_year}/${r.course_code}/${r.academic_year}/${r.semester}/${r.section_code}`;

export interface Change {
  entity: "department" | "course" | "instructor" | "offering";
  key: string;
  action: "create" | "update";
  before: Record<string, unknown> | null;
  after: Record<string, unknown>;
  line: number;
}

export interface PlanResult {
  changes: Change[];
  unchanged: number;
  warnings: string[];
}

const d = (s: string | null) => (s ? new Date(`${s}T00:00:00Z`) : null);
const ds = (v: Date | null | undefined) => (v ? v.toISOString().slice(0, 10) : null);

function diff(before: Record<string, unknown>, after: Record<string, unknown>): boolean {
  return Object.keys(after).some((k) => JSON.stringify(before[k] ?? null) !== JSON.stringify(after[k] ?? null));
}

type Tx = Prisma.TransactionClient;

/** DB との差分を計算する（書き込みなし） */
export async function planImport(rows: ParsedFile["rows"], db: Tx | ReturnType<typeof getDb> = getDb()): Promise<PlanResult> {
  const changes: Change[] = [];
  const warnings: string[] = [];
  let unchanged = 0;
  const seenDept = new Set<string>();
  const seenCourse = new Set<string>();
  const seenInstructor = new Set<string>();

  for (const { line, row } of rows) {
    const deptKey = `${row.department_code}@${row.department_valid_from_year}`;
    const deptAfter = { code: row.department_code, validFromYear: row.department_valid_from_year, facultyName: row.faculty_name, departmentName: row.department_name };
    const dept = await db.department.findUnique({ where: { code_validFromYear: { code: row.department_code, validFromYear: row.department_valid_from_year } } });
    if (!seenDept.has(deptKey)) {
      seenDept.add(deptKey);
      if (!dept) changes.push({ entity: "department", key: deptKey, action: "create", before: null, after: deptAfter, line });
      else {
        const before = { code: dept.code, validFromYear: dept.validFromYear, facultyName: dept.facultyName, departmentName: dept.departmentName };
        if (diff(before, deptAfter)) changes.push({ entity: "department", key: deptKey, action: "update", before, after: deptAfter, line });
      }
    }

    const courseKey = `${deptKey}/${row.course_code}`;
    const courseAfter = { courseCode: row.course_code, nameJa: row.name_ja, nameEn: row.name_en, credits: row.credits, courseType: row.course_type };
    const course = dept ? await db.course.findUnique({ where: { courseCode_departmentId: { courseCode: row.course_code, departmentId: dept.id } } }) : null;
    if (!seenCourse.has(courseKey)) {
      seenCourse.add(courseKey);
      if (!course) {
        const sameCode = await db.course.count({ where: { courseCode: row.course_code } });
        if (sameCode > 0) warnings.push(`${line}行目: 科目コード ${row.course_code} は別学科に既に存在します。自動統合せず別科目として登録します。`);
        changes.push({ entity: "course", key: courseKey, action: "create", before: null, after: courseAfter, line });
      } else {
        const before = { courseCode: course.courseCode, nameJa: course.nameJa, nameEn: course.nameEn, credits: Number(course.credits), courseType: course.courseType };
        if (diff(before, courseAfter)) {
          if (before.nameJa !== courseAfter.nameJa) warnings.push(`${line}行目: 科目 ${row.course_code} の名称が変わります（${before.nameJa} → ${courseAfter.nameJa}）。別科目でないか確認してください。`);
          changes.push({ entity: "course", key: courseKey, action: "update", before, after: courseAfter, line });
        }
      }
    }

    for (const ins of row.instructors) {
      if (seenInstructor.has(ins.externalKey)) continue;
      seenInstructor.add(ins.externalKey);
      const existing = await db.instructor.findUnique({ where: { externalKey: ins.externalKey } });
      const after = { externalKey: ins.externalKey, displayName: ins.displayName };
      if (!existing) {
        const sameName = await db.instructor.count({ where: { displayName: ins.displayName } });
        if (sameName > 0) warnings.push(`${line}行目: 同名の教員（${ins.displayName}）が別の external_key で存在します。自動統合しません。`);
        changes.push({ entity: "instructor", key: ins.externalKey, action: "create", before: null, after, line });
      } else if (existing.displayName !== ins.displayName) {
        changes.push({ entity: "instructor", key: ins.externalKey, action: "update", before: { externalKey: existing.externalKey, displayName: existing.displayName }, after, line });
      }
    }

    const offKey = offeringNaturalKey(row);
    const offAfter = {
      academicYear: row.academic_year,
      semester: row.semester,
      sectionCode: row.section_code,
      campus: row.campus,
      officialFormat: row.official_format,
      startDate: row.start_date,
      endDate: row.end_date,
      gradeReleaseDate: row.grade_release_date,
      gradingScheme: row.grading_scheme,
      syllabusUrl: row.syllabus_url,
      instructors: row.instructors.map((i) => i.externalKey).sort(),
      schedules: row.schedules.map((s) => `${s.dayOfWeek}:${s.period ?? ""}`).sort(),
    };
    const offering = course
      ? await db.courseOffering.findUnique({
          where: { courseId_academicYear_semester_sectionCode: { courseId: course.id, academicYear: row.academic_year, semester: row.semester, sectionCode: row.section_code } },
          include: { instructors: { include: { instructor: true } }, schedules: true },
        })
      : null;
    if (!offering) {
      changes.push({ entity: "offering", key: offKey, action: "create", before: null, after: offAfter, line });
      continue;
    }
    const before = {
      academicYear: offering.academicYear,
      semester: offering.semester,
      sectionCode: offering.sectionCode,
      campus: offering.campus,
      officialFormat: offering.officialFormat,
      startDate: ds(offering.startDate),
      endDate: ds(offering.endDate),
      gradeReleaseDate: ds(offering.gradeReleaseDate),
      gradingScheme: offering.gradingScheme,
      syllabusUrl: offering.syllabusUrl,
      instructors: offering.instructors.map((i) => i.instructor.externalKey).sort(),
      schedules: offering.schedules.map((s) => `${s.dayOfWeek}:${s.period ?? ""}`).sort(),
    };
    if (diff(before, offAfter)) changes.push({ entity: "offering", key: offKey, action: "update", before, after: offAfter, line });
    else unchanged++;
  }
  return { changes, unchanged, warnings };
}

/** 差分を 1 トランザクションで適用し、バッチ ID を返す */
export async function applyImport(sourceName: string, parsed: ParsedFile): Promise<{ batchId: string; plan: PlanResult }> {
  if (parsed.errors.length) throw new Error("検証エラーがあるため適用できません");
  const db = getDb();
  return db.$transaction(
    async (tx) => {
      const plan = await planImport(parsed.rows, tx);
      const batch = await tx.masterImportBatch.create({
        data: {
          sourceName,
          fileSha256: parsed.sha256,
          rowCount: parsed.rows.length,
          status: "APPLIED",
          summary: summarize(plan) as unknown as Prisma.InputJsonValue,
        },
      });
      let seq = 0;
      const record = (entity: string, entityId: string, action: string, before: unknown, after: unknown) =>
        tx.masterImportChange.create({
          data: {
            batchId: batch.id,
            seq: seq++,
            entity,
            entityId,
            action,
            before: (before ?? undefined) as Prisma.InputJsonValue | undefined,
            after: (after ?? undefined) as Prisma.InputJsonValue | undefined,
          },
        });

      for (const c of plan.changes) {
        const row = parsed.rows.find((r) => r.line === c.line)!.row;
        if (c.entity === "department") {
          const a = c.after as { code: string; validFromYear: number; facultyName: string; departmentName: string };
          const rec = await tx.department.upsert({
            where: { code_validFromYear: { code: a.code, validFromYear: a.validFromYear } },
            update: { facultyName: a.facultyName, departmentName: a.departmentName },
            create: a,
          });
          await record("department", rec.id, c.action, c.before, c.after);
        } else if (c.entity === "course") {
          const dept = await tx.department.findUniqueOrThrow({ where: { code_validFromYear: { code: row.department_code, validFromYear: row.department_valid_from_year } } });
          const data = { nameJa: row.name_ja, nameEn: row.name_en, credits: row.credits, courseType: row.course_type };
          const rec = await tx.course.upsert({
            where: { courseCode_departmentId: { courseCode: row.course_code, departmentId: dept.id } },
            update: data,
            create: { ...data, courseCode: row.course_code, departmentId: dept.id },
          });
          await record("course", rec.id, c.action, c.before, c.after);
        } else if (c.entity === "instructor") {
          const a = c.after as { externalKey: string; displayName: string };
          const rec = await tx.instructor.upsert({ where: { externalKey: a.externalKey }, update: { displayName: a.displayName }, create: a });
          await record("instructor", rec.id, c.action, c.before, c.after);
        }
      }
      // 開講クラスは学科・科目・教員の後に処理する
      for (const c of plan.changes.filter((x) => x.entity === "offering")) {
        const row = parsed.rows.find((r) => r.line === c.line)!.row;
        const dept = await tx.department.findUniqueOrThrow({ where: { code_validFromYear: { code: row.department_code, validFromYear: row.department_valid_from_year } } });
        const course = await tx.course.findUniqueOrThrow({ where: { courseCode_departmentId: { courseCode: row.course_code, departmentId: dept.id } } });
        const data = {
          campus: row.campus,
          officialFormat: row.official_format,
          startDate: d(row.start_date)!,
          endDate: d(row.end_date)!,
          gradeReleaseDate: d(row.grade_release_date),
          gradingScheme: row.grading_scheme,
          syllabusUrl: row.syllabus_url,
        };
        const rec = await tx.courseOffering.upsert({
          where: { courseId_academicYear_semester_sectionCode: { courseId: course.id, academicYear: row.academic_year, semester: row.semester, sectionCode: row.section_code } },
          update: { ...data, metadataVersion: { increment: 1 } },
          create: { ...data, courseId: course.id, academicYear: row.academic_year, semester: row.semester, sectionCode: row.section_code },
        });
        await tx.offeringSchedule.deleteMany({ where: { offeringId: rec.id } });
        if (row.schedules.length) {
          await tx.offeringSchedule.createMany({ data: row.schedules.map((s) => ({ offeringId: rec.id, dayOfWeek: s.dayOfWeek, period: s.period })) });
        }
        await tx.offeringInstructor.deleteMany({ where: { offeringId: rec.id } });
        for (const [i, ins] of row.instructors.entries()) {
          const instr = await tx.instructor.findUniqueOrThrow({ where: { externalKey: ins.externalKey } });
          await tx.offeringInstructor.create({ data: { offeringId: rec.id, instructorId: instr.id, role: i === 0 ? "PRIMARY" : "CO" } });
        }
        await record("offering", rec.id, c.action, c.before, c.after);
      }
      return { batchId: batch.id, plan };
    },
    { timeout: 120_000, maxWait: 10_000 },
  );
}

export function summarize(plan: PlanResult) {
  const count = (entity: string, action: string) => plan.changes.filter((c) => c.entity === entity && c.action === action).length;
  return {
    departments: { create: count("department", "create"), update: count("department", "update") },
    courses: { create: count("course", "create"), update: count("course", "update") },
    instructors: { create: count("instructor", "create"), update: count("instructor", "update") },
    offerings: { create: count("offering", "create"), update: count("offering", "update"), unchanged: plan.unchanged },
    warnings: plan.warnings.length,
  };
}

/**
 * バッチのロールバック。変更を逆順に戻す。
 * - create → 削除（レビュー・通報が紐付いた開講クラス、他の開講を持つ科目等は削除できないため中止）
 * - update → before の値に復元
 * 後続のバッチが同じレコードを更新している場合は、最新バッチから順に戻すこと。
 */
export async function rollbackImport(batchId: string): Promise<{ reverted: number }> {
  const db = getDb();
  return db.$transaction(
    async (tx) => {
      const batch = await tx.masterImportBatch.findUnique({ where: { id: batchId }, include: { changes: { orderBy: { seq: "desc" } } } });
      if (!batch) throw new Error("バッチが見つかりません");
      if (batch.status !== "APPLIED") throw new Error(`このバッチは ${batch.status} 状態のためロールバックできません`);
      const later = await tx.masterImportBatch.count({ where: { createdAt: { gt: batch.createdAt }, status: "APPLIED" } });
      if (later > 0) throw new Error("後続の適用済みバッチがあります。新しいバッチから順にロールバックしてください。");

      for (const c of batch.changes) {
        const before = c.before as Record<string, unknown> | null;
        if (c.entity === "offering") {
          if (c.action === "create") {
            const refs = await tx.review.count({ where: { offeringId: c.entityId } });
            const reps = await tx.report.count({ where: { offeringId: c.entityId } });
            if (refs + reps > 0) throw new Error(`開講クラス ${c.entityId} にレビューまたは通報があるため削除できません`);
            await tx.courseStatistic.deleteMany({ where: { offeringId: c.entityId } });
            await tx.reviewSubmissionKey.deleteMany({ where: { offeringId: c.entityId } });
            await tx.courseOffering.delete({ where: { id: c.entityId } });
          } else if (before) {
            await tx.courseOffering.update({
              where: { id: c.entityId },
              data: {
                campus: before.campus as Campus,
                officialFormat: (before.officialFormat as ClassFormat | null) ?? null,
                startDate: d(before.startDate as string)!,
                endDate: d(before.endDate as string)!,
                gradeReleaseDate: d(before.gradeReleaseDate as string | null),
                gradingScheme: before.gradingScheme as GradingScheme,
                syllabusUrl: (before.syllabusUrl as string | null) ?? null,
                metadataVersion: { increment: 1 },
              },
            });
            await tx.offeringSchedule.deleteMany({ where: { offeringId: c.entityId } });
            const scheds = (before.schedules as string[]).map((s) => {
              const [day, p] = s.split(":");
              return { offeringId: c.entityId, dayOfWeek: day as DayOfWeek, period: p ? Number(p) : null };
            });
            if (scheds.length) await tx.offeringSchedule.createMany({ data: scheds });
            await tx.offeringInstructor.deleteMany({ where: { offeringId: c.entityId } });
            for (const [i, key] of (before.instructors as string[]).entries()) {
              const instr = await tx.instructor.findUniqueOrThrow({ where: { externalKey: key } });
              await tx.offeringInstructor.create({ data: { offeringId: c.entityId, instructorId: instr.id, role: i === 0 ? "PRIMARY" : "CO" } });
            }
          }
        } else if (c.entity === "instructor") {
          if (c.action === "create") {
            const used = await tx.offeringInstructor.count({ where: { instructorId: c.entityId } });
            if (used > 0) throw new Error(`教員 ${c.entityId} は他の開講クラスで使用中のため削除できません`);
            await tx.instructor.delete({ where: { id: c.entityId } });
          } else if (before) await tx.instructor.update({ where: { id: c.entityId }, data: { displayName: before.displayName as string } });
        } else if (c.entity === "course") {
          if (c.action === "create") {
            const used = await tx.courseOffering.count({ where: { courseId: c.entityId } });
            if (used > 0) throw new Error(`科目 ${c.entityId} に開講クラスが残っているため削除できません`);
            await tx.courseStatistic.deleteMany({ where: { courseId: c.entityId } });
            await tx.course.delete({ where: { id: c.entityId } });
          } else if (before) {
            await tx.course.update({
              where: { id: c.entityId },
              data: { nameJa: before.nameJa as string, nameEn: (before.nameEn as string | null) ?? null, credits: before.credits as number, courseType: before.courseType as CourseType },
            });
          }
        } else if (c.entity === "department") {
          if (c.action === "create") {
            const used = await tx.course.count({ where: { departmentId: c.entityId } });
            if (used > 0) throw new Error(`学科 ${c.entityId} に科目が残っているため削除できません`);
            await tx.department.delete({ where: { id: c.entityId } });
          } else if (before) {
            await tx.department.update({ where: { id: c.entityId }, data: { facultyName: before.facultyName as string, departmentName: before.departmentName as string } });
          }
        }
      }
      await tx.masterImportBatch.update({ where: { id: batchId }, data: { status: "ROLLED_BACK", rolledBackAt: new Date() } });
      return { reverted: batch.changes.length };
    },
    { timeout: 120_000, maxWait: 10_000 },
  );
}
