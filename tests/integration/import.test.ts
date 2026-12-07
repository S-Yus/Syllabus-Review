import { describe, expect, it } from "vitest";
import { applyImport, parseCsv, planImport, rollbackImport } from "@/server/import/courses-import";
import { getDb } from "@/server/db/client";
import { insertPublishedReviews } from "../helpers/flows";

const HEADER =
  "department_code,faculty_name,department_name,department_valid_from_year,course_code,name_ja,name_en,credits,course_type,academic_year,semester,section_code,campus,official_format,start_date,end_date,grade_release_date,grading_scheme,syllabus_url,instructors,schedules";
const row = (o: { code?: string; end?: string; teacher?: string; sched?: string } = {}) =>
  `IMP-T,【架空】学部,【架空】学科,2020,${o.code ?? "IMP101"},【架空】取込テスト,Import Test,2,LECTURE,2025,SPRING,-,OMIYA,IN_PERSON,2025-04-10,${o.end ?? "2025-07-31"},2025-09-10,UNDERGRADUATE_SABCDF,,${o.teacher ?? "imp-t01:架空 太郎"},${o.sched ?? "MON:2"}`;
const csv = (...rows: string[]) => [HEADER, ...rows].join("\n");

describe("CSV 取り込み（差分・適用・ロールバック）", () => {
  it("新規作成を計画・適用し、同じファイルの再適用は変更なし（冪等）", async () => {
    const parsed = parseCsv(csv(row(), row({ code: "IMP102", sched: "TUE:3|UNSPECIFIED:" })));
    expect(parsed.errors).toEqual([]);
    const plan = await planImport(parsed.rows);
    expect(plan.changes.filter((c) => c.action === "create" && c.entity === "offering")).toHaveLength(2);
    await applyImport("t1.csv", parsed);
    expect(await getDb().courseOffering.count()).toBe(2);

    const again = await planImport(parseCsv(csv(row(), row({ code: "IMP102", sched: "TUE:3|UNSPECIFIED:" }))).rows);
    expect(again.changes).toEqual([]);
    expect(again.unchanged).toBe(2);
  });

  it("変更は before/after 付きの差分になり、ロールバックで元の値に戻る", async () => {
    await applyImport("base.csv", parseCsv(csv(row())));
    const parsed = parseCsv(csv(row({ end: "2025-08-05", teacher: "imp-t02:架空 花子", sched: "WED:1" })));
    const plan = await planImport(parsed.rows);
    const upd = plan.changes.find((c) => c.entity === "offering" && c.action === "update")!;
    expect(upd.before).toMatchObject({ endDate: "2025-07-31", instructors: ["imp-t01"], schedules: ["MON:2"] });
    expect(upd.after).toMatchObject({ endDate: "2025-08-05", instructors: ["imp-t02"], schedules: ["WED:1"] });

    const { batchId } = await applyImport("change.csv", parsed);
    const db = getDb();
    let o = await db.courseOffering.findFirstOrThrow({ include: { schedules: true, instructors: { include: { instructor: true } } } });
    expect(o.endDate.toISOString().slice(0, 10)).toBe("2025-08-05");

    await rollbackImport(batchId);
    o = await db.courseOffering.findFirstOrThrow({ include: { schedules: true, instructors: { include: { instructor: true } } } });
    expect(o.endDate.toISOString().slice(0, 10)).toBe("2025-07-31");
    expect(o.schedules.map((s) => `${s.dayOfWeek}:${s.period}`)).toEqual(["MON:2"]);
    expect(o.instructors.map((i) => i.instructor.externalKey)).toEqual(["imp-t01"]);
    // 新しく作られた教員はロールバックで削除される
    expect(await db.instructor.count({ where: { externalKey: "imp-t02" } })).toBe(0);
    expect((await db.masterImportBatch.findUniqueOrThrow({ where: { id: batchId } })).status).toBe("ROLLED_BACK");
  });

  it("後続バッチがある場合は古いバッチをロールバックできない", async () => {
    const first = await applyImport("a.csv", parseCsv(csv(row())));
    await applyImport("b.csv", parseCsv(csv(row({ end: "2025-08-01" }))));
    await expect(rollbackImport(first.batchId)).rejects.toThrow(/後続/);
  });

  it("レビューが紐付いた開講クラスはロールバックで削除しない（全体を中止）", async () => {
    const { batchId } = await applyImport("r.csv", parseCsv(csv(row())));
    const o = await getDb().courseOffering.findFirstOrThrow();
    await insertPublishedReviews(o.id, 1);
    await expect(rollbackImport(batchId)).rejects.toThrow(/レビューまたは通報/);
    // トランザクションで中止されるため何も消えていない
    expect(await getDb().courseOffering.count()).toBe(1);
    expect(await getDb().review.count()).toBe(1);
  });

  it("検証エラーのあるファイルは適用できない（シラバス URL は大学シラバスの https のみ）", async () => {
    const bad = row().replace(",UNDERGRADUATE_SABCDF,,", ",UNDERGRADUATE_SABCDF,http://example.com/x,");
    const parsed = parseCsv(csv(bad));
    expect(parsed.errors.length).toBeGreaterThan(0);
    await expect(applyImport("bad.csv", parsed)).rejects.toThrow(/検証エラー/);
    expect(await getDb().courseOffering.count()).toBe(0);
  });
});
