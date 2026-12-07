/**
 * 開発用シードデータ（すべて架空）。
 * - 科目マスタは prisma/seed-data/courses.sample.csv を CSV インポータ経由で投入する。
 * - レビューは固定シードの擬似乱数で生成する（実在の学生・教員・講義とは無関係）。
 * - 本番環境では実行を拒否する。
 */
import "../scripts/_env";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Prisma } from "@/generated/prisma/client";
import { jstDate } from "@/lib/dates";
import { closeDbForTests, getDb } from "@/server/db/client";
import { applyImport, parseCsv } from "@/server/import/courses-import";
import { closeRedisForTests } from "@/server/redis/client";
import { runStatisticsSnapshot } from "@/server/services/statistics-service";
import { REVIEW_SCHEMA_VERSION } from "@/features/reviews/schema";
import scoringConfig from "@config/scoring.json";

if (process.env.NODE_ENV === "production" || process.env.APP_ENV === "production") {
  console.error("本番環境ではシードを実行できません。");
  process.exit(1);
}

function mulberry32(seed: number) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rand = mulberry32(20261207);
const pick = <T,>(xs: readonly T[], w?: readonly number[]): T => {
  if (!w) return xs[Math.floor(rand() * xs.length)]!;
  const total = w.reduce((a, b) => a + b, 0);
  let r = rand() * total;
  for (let i = 0; i < xs.length; i++) if ((r -= w[i]!) < 0) return xs[i]!;
  return xs[xs.length - 1]!;
};
const clamp = (x: number) => Math.max(1, Math.min(5, Math.round(x)));

const PROFILES: Record<string, { diff: number; work: number; grades: number[]; attendance: string; assess: string[] }> = {
  XIE101: { diff: 3.4, work: 3, grades: [15, 30, 25, 15, 15], attendance: "MOST_CLASSES", assess: ["FINAL_EXAM", "QUIZ"] },
  XIE102: { diff: 3, work: 4.2, grades: [25, 35, 20, 12, 8], attendance: "EVERY_CLASS", assess: ["ASSIGNMENT", "REPORT"] },
  XIE201: { diff: 4, work: 3.6, grades: [10, 22, 28, 20, 20], attendance: "IRREGULAR", assess: ["MIDTERM_EXAM", "FINAL_EXAM"] },
  XME110: { diff: 3.8, work: 3, grades: [8, 25, 30, 20, 17], attendance: "MOST_CLASSES", assess: ["FINAL_EXAM", "REPORT"] },
  XME210: { diff: 2.8, work: 4.5, grades: [20, 45, 25, 8, 2], attendance: "EVERY_CLASS", assess: ["LAB", "REPORT"] },
  XSD120: { diff: 3.2, work: 2.5, grades: [18, 28, 26, 16, 12], attendance: "NONE", assess: ["QUIZ", "FINAL_EXAM"] },
  XSD130: { diff: 3.6, work: 2.8, grades: [12, 26, 30, 18, 14], attendance: "IRREGULAR", assess: ["MIDTERM_EXAM", "FINAL_EXAM", "QUIZ"] },
  XSD300: { diff: 2.5, work: 3.5, grades: [40, 40, 15, 5, 0], attendance: "EVERY_CLASS", assess: ["PRESENTATION", "PARTICIPATION"] },
};
const COMMENTS = [
  "毎週の小テストで復習のペースが作れた。前半の内容を確実に押さえておくと後半が楽になる。",
  "演習の量は多いが、質問すると丁寧に対応してもらえた。早めに課題に取りかかるのがおすすめ。",
  "板書が中心なのでノートを取る習慣がある人に向いている。教科書の例題を解いておくと理解が深まる。",
  "グループでの作業が多く、日程調整に時間がかかった。分担を最初に決めておくとよい。",
  "オンデマンド動画は倍速でも理解できる構成。期限直前に溜めないように注意。",
];

async function main() {
  const db = getDb();
  if ((await db.review.count()) > 0) {
    console.log("既にレビューが存在するためシードをスキップしました（DB を初期化してから再実行してください）。");
    return;
  }
  const parsed = parseCsv(readFileSync(join(process.cwd(), "prisma/seed-data/courses.sample.csv"), "utf8"));
  if (parsed.errors.length) throw new Error(JSON.stringify(parsed.errors));
  const { batchId } = await applyImport("courses.sample.csv (seed)", parsed);
  console.log(`科目マスタを投入しました（batch ${batchId}）`);

  const today = jstDate();
  const offerings = await db.courseOffering.findMany({ include: { course: true }, orderBy: [{ academicYear: "asc" }] });
  const bands = ["BELOW_2_0", "FROM_2_0_TO_2_4", "FROM_2_5_TO_2_9", "FROM_3_0_TO_3_4", "FROM_3_5_TO_4_0", "NO_GPA", "UNDISCLOSED"] as const;
  const bandW = [8, 18, 26, 26, 14, 2, 6];
  const timeBands = ["MIN_0_30", "MIN_30_60", "HOUR_1_2", "HOUR_2_4", "HOUR_4_6", "HOUR_6_PLUS"] as const;
  let created = 0;

  for (const o of offerings) {
    if (o.endDate >= today) continue; // 未終了の講義には成績確定済みレビューを作らない
    const p = PROFILES[o.course.courseCode];
    if (!p) continue;
    // 件数：一部は公開閾値（10件）未満にして「データ不足」表示を確認できるようにする
    const n = o.course.courseCode === "XSD300" ? 6 : o.sectionCode === "B" ? 4 : 12 + Math.floor(rand() * 30);
    const rows: Prisma.ReviewCreateManyInput[] = [];
    for (let i = 0; i < n; i++) {
      const grade = pick(["S", "A", "B", "C", "F"] as const, p.grades);
      const gp = { S: 4, A: 3, B: 2, C: 1, F: 0 }[grade];
      const difficulty = clamp(p.diff + (rand() - 0.5) * 1.6 - (gp - 2) * 0.2);
      const workload = clamp(p.work + (rand() - 0.5) * 1.6);
      const hasComment = rand() < 0.3;
      const commentApproved = rand() < 0.7;
      const midterm = p.assess.includes("MIDTERM_EXAM") ? "YES" : "NO";
      const final = p.assess.includes("FINAL_EXAM") ? "YES" : "NO";
      const pending = rand() < 0.05;
      rows.push({
        offeringId: o.id,
        gpaBand: pick(bands, bandW),
        acquiredGrade: grade,
        enrollmentStatus: "COMPLETED",
        gradingStatus: "FINALIZED",
        observedFormat: o.officialFormat ?? "IN_PERSON",
        schemaVersion: REVIEW_SCHEMA_VERSION,
        attendanceFrequency: rand() < 0.85 ? (p.attendance as never) : "UNKNOWN",
        attendanceMethods: p.attendance === "NONE" ? ["NONE"] : [pick(["LMS", "ROLL_CALL", "QR_CODE", "IN_CLASS_TASK"] as const)],
        attendanceRequired: p.attendance === "EVERY_CLASS" ? "REQUIRED" : p.attendance === "NONE" ? "OPTIONAL" : pick(["REQUIRED", "OPTIONAL", "UNKNOWN"] as const),
        weeklyStudyTime: timeBands[Math.max(0, Math.min(5, Math.round(workload - 1 + (rand() - 0.5))))]!,
        assignmentFrequency: p.assess.includes("ASSIGNMENT") || p.assess.includes("LAB") ? "WEEKLY" : pick(["BIWEEKLY", "MONTHLY", "FEW_PER_TERM"] as const),
        assignmentTime: timeBands[Math.max(0, Math.min(5, Math.round(workload - 1.5 + (rand() - 0.5))))]!,
        reportCount: p.assess.includes("REPORT") ? 2 + Math.floor(rand() * 8) : null,
        groupWorkFrequency: o.course.courseType === "EXPERIMENT" ? "OFTEN" : pick(["SOMETIMES", "RARELY", "NONE"] as const),
        presentationCount: p.assess.includes("PRESENTATION") ? 1 + Math.floor(rand() * 3) : null,
        workloadRating: workload,
        perceivedDifficulty: difficulty,
        assessmentMethods: p.assess as never,
        midtermExam: midterm,
        finalExam: final,
        examFormats: midterm === "YES" || final === "YES" ? ["WRITTEN"] : [],
        midtermMaterialPolicy: midterm === "YES" ? pick(["NOT_ALLOWED", "HANDWRITTEN_NOTES"] as const) : "NO_EXAM",
        finalMaterialPolicy: final === "YES" ? pick(["NOT_ALLOWED", "SPECIFIED_ONLY", "HANDWRITTEN_NOTES"] as const) : "NO_EXAM",
        assessmentWeights: undefined,
        assessmentWeightsExact: false,
        evaluationClarity: clamp(3.5 + (rand() - 0.5) * 2),
        comment: hasComment ? pick(COMMENTS) : null,
        commentStatus: hasComment ? (commentApproved ? "APPROVED" : "PENDING") : null,
        status: pending ? "PENDING" : "PUBLISHED",
        qualityScore: pending ? 72 : 88 + Math.floor(rand() * 13),
        scoringVersion: scoringConfig.version,
        metadataVersion: o.metadataVersion,
        createdDate: new Date(Math.min(o.endDate.getTime() + Math.floor(rand() * 200) * 86400_000, today.getTime())),
        updatedDate: new Date(Math.min(o.endDate.getTime() + 200 * 86400_000, today.getTime())),
      });
    }
    await db.review.createMany({ data: rows });
    created += rows.length;
  }
  console.log(`架空レビューを ${created} 件作成しました`);
  const r = await runStatisticsSnapshot();
  console.log(`統計スナップショットを作成しました: ${JSON.stringify(r)}`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(async () => {
    await closeDbForTests();
    await closeRedisForTests();
  });
