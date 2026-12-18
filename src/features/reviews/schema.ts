import { z } from "zod";
import { credentialProofSchema } from "@/features/credentials/schema";
import {
  AcquiredGrade,
  ActivityFrequency,
  AssessmentMethod,
  AssignmentFrequency,
  AttendanceFrequency,
  AttendanceMethod,
  AttendanceRequirement,
  Campus,
  ClassFormat,
  DayOfWeek,
  EnrollmentStatus,
  ExamFormat,
  GpaBand,
  GradingStatus,
  MaterialPolicy,
  TimeBand,
  YesNoUnknown,
} from "@/generated/prisma/enums";
import { countGraphemes, normalizeComment } from "./text";

/**
 * レビュー入力スキーマ（クライアント・サーバー共用）。
 * 明確に不正なデータ（範囲外・存在しない enum・明確な内部矛盾）はここで拒否する（HTTP 422）。
 * 修正可能な軽度の矛盾は InternalConsistencyDetector で減点のみ行う。
 */

export const REVIEW_SCHEMA_VERSION = 1;
export const COMMENT_MAX_LENGTH = 300;

const rating = z.number().int().min(1).max(5).nullable();
const uniqueArray = <T extends z.ZodType>(item: T, min: number, max: number) =>
  z
    .array(item)
    .min(min)
    .max(max)
    .refine((arr) => new Set(arr as unknown[]).size === arr.length, { message: "重複した選択肢があります" });

export const PASSING_GRADES = new Set(["S", "A", "B", "C"]);
export const FINAL_GRADES = new Set(["S", "A", "B", "C", "D", "F", "FAIL_UNSPECIFIED"]);
const EXAM_POLICY_WHEN_ABSENT = new Set(["NO_EXAM", "UNKNOWN"]);

export const assessmentWeightsSchema = z
  .partialRecord(z.enum(AssessmentMethod), z.number().int().min(0).max(100))
  .refine((w) => Object.keys(w).length <= 11);

export const commentSchema = z
  .string()
  .max(COMMENT_MAX_LENGTH * 4)
  .nullable()
  .transform((v, ctx) => {
    if (v === null) return null;
    const n = normalizeComment(v);
    if (n.hasControlChars) {
      ctx.addIssue({ code: "custom", message: "使用できない制御文字が含まれています" });
      return z.NEVER;
    }
    if (n.text.length === 0) return null;
    if (countGraphemes(n.text) > COMMENT_MAX_LENGTH) {
      ctx.addIssue({ code: "custom", message: `自由記述は${COMMENT_MAX_LENGTH}文字以内で入力してください` });
      return z.NEVER;
    }
    return n.text;
  });

export const reviewFieldsSchema = z.object({
  gpaBand: z.enum(GpaBand),
  acquiredGrade: z.enum(AcquiredGrade),
  enrollmentStatus: z.enum(EnrollmentStatus),
  gradingStatus: z.enum(GradingStatus),
  observedFormat: z.enum(ClassFormat),

  claimedDay: z.enum([...Object.values(DayOfWeek), "UNKNOWN"] as unknown as [DayOfWeek | "UNKNOWN", ...(DayOfWeek | "UNKNOWN")[]]).default("UNKNOWN"),
  claimedPeriod: z.number().int().min(1).max(10).nullable().default(null),
  claimedCampus: z.enum([...Object.values(Campus), "UNKNOWN"] as unknown as [Campus | "UNKNOWN", ...(Campus | "UNKNOWN")[]]).default("UNKNOWN"),

  attendanceFrequency: z.enum(AttendanceFrequency),
  attendanceMethods: uniqueArray(z.enum(AttendanceMethod), 1, 9),
  attendanceRequired: z.enum(AttendanceRequirement),

  weeklyStudyTime: z.enum(TimeBand),
  assignmentFrequency: z.enum(AssignmentFrequency),
  assignmentTime: z.enum(TimeBand),
  reportCount: z.number().int().min(0).max(50).nullable(),
  groupWorkFrequency: z.enum(ActivityFrequency),
  presentationCount: z.number().int().min(0).max(30).nullable(),
  workloadRating: rating,
  perceivedDifficulty: rating,

  assessmentMethods: uniqueArray(z.enum(AssessmentMethod), 1, 11),
  midtermExam: z.enum(YesNoUnknown),
  finalExam: z.enum(YesNoUnknown),
  examFormats: uniqueArray(z.enum(ExamFormat), 0, 7),
  midtermMaterialPolicy: z.enum(MaterialPolicy),
  finalMaterialPolicy: z.enum(MaterialPolicy),
  assessmentWeights: assessmentWeightsSchema.nullable(),
  assessmentWeightsExact: z.boolean(),
  evaluationClarity: rating,

  comment: commentSchema,
});

export type ReviewFields = z.output<typeof reviewFieldsSchema>;

/** 明確な内部矛盾（HTTP 422 で拒否） */
export function hardContradictions(f: ReviewFields): { path: string; message: string }[] {
  const issues: { path: string; message: string }[] = [];
  const add = (path: string, message: string) => issues.push({ path, message });

  // 出席確認
  const methods = new Set(f.attendanceMethods);
  const concreteMethods = f.attendanceMethods.filter((m) => m !== "NONE" && m !== "UNKNOWN");
  if (methods.has("NONE") && f.attendanceMethods.length > 1) {
    add("attendanceMethods", "「なし」は他の出席確認方法と同時に選択できません");
  }
  if (methods.has("UNKNOWN") && f.attendanceMethods.length > 1) {
    add("attendanceMethods", "「不明」は他の出席確認方法と同時に選択できません");
  }
  if (f.attendanceFrequency === "NONE" && concreteMethods.length > 0) {
    add("attendanceMethods", "出席確認「なし」と回答した場合、出席確認方法は選択できません");
  }
  if ((f.attendanceFrequency === "EVERY_CLASS" || f.attendanceFrequency === "MOST_CLASSES") && methods.has("NONE")) {
    add("attendanceMethods", "出席確認がある場合、確認方法に「なし」は選択できません");
  }

  // 評価方法
  const am = new Set(f.assessmentMethods);
  if (am.has("UNKNOWN") && f.assessmentMethods.length > 1) {
    add("assessmentMethods", "「不明」は他の評価方法と同時に選択できません");
  }

  // 試験と持ち込み条件
  const checkExam = (exam: string, policy: string, path: string, label: string) => {
    if (exam === "NO" && !EXAM_POLICY_WHEN_ABSENT.has(policy)) {
      add(path, `${label}「なし」と回答した場合、持ち込み条件は「試験なし」または「不明」を選択してください`);
    }
    if (exam === "YES" && policy === "NO_EXAM") {
      add(path, `${label}「あり」と回答した場合、持ち込み条件に「試験なし」は選択できません`);
    }
  };
  checkExam(f.midtermExam, f.midtermMaterialPolicy, "midtermMaterialPolicy", "中間試験");
  checkExam(f.finalExam, f.finalMaterialPolicy, "finalMaterialPolicy", "期末試験");
  if (f.midtermExam === "NO" && f.finalExam === "NO" && f.examFormats.some((x) => x !== "UNKNOWN")) {
    add("examFormats", "試験がない場合、試験形式は選択できません");
  }

  // 配点
  if (f.assessmentWeights) {
    const entries = Object.entries(f.assessmentWeights);
    const sum = entries.reduce((s, [, v]) => s + (v ?? 0), 0);
    if (sum > 100) add("assessmentWeights", "配点の合計が100%を超えています");
    if (f.assessmentWeightsExact && sum !== 100) add("assessmentWeights", "正確な配点として入力する場合は合計を100%にしてください");
    for (const [k] of entries) {
      if (!am.has(k as (typeof f.assessmentMethods)[number])) add("assessmentWeights", "選択していない評価方法に配点が入力されています");
      if (k === "UNKNOWN") add("assessmentWeights", "「不明」に配点は入力できません");
    }
  } else if (f.assessmentWeightsExact) {
    add("assessmentWeights", "正確な配点を入力してください");
  }

  // 履修状況と成績
  if (f.enrollmentStatus === "WITHDREW" && PASSING_GRADES.has(f.acquiredGrade)) {
    add("acquiredGrade", "履修を中止した場合、S〜Cの成績は選択できません");
  }
  if (f.enrollmentStatus === "IN_PROGRESS" && f.acquiredGrade !== "PENDING") {
    add("acquiredGrade", "履修中の場合、成績は「未定」を選択してください");
  }
  if (f.gradingStatus === "NOT_YET" && FINAL_GRADES.has(f.acquiredGrade)) {
    add("acquiredGrade", "成績が未確定の場合、成績は「未定」を選択してください");
  }
  if (f.gradingStatus === "FINALIZED" && f.acquiredGrade === "PENDING") {
    add("acquiredGrade", "成績が確定している場合、獲得した成績を選択してください");
  }
  return issues;
}

export const confirmationsSchema = z.object({
  attended: z.literal(true),
  fromExperience: z.literal(true),
  noPersonalInfo: z.literal(true),
  noExamContent: z.literal(true),
  agreeGuidelines: z.literal(true),
});

export const createReviewSchema = reviewFieldsSchema
  .extend({
    offeringId: z.uuid(),
    formId: z.string().regex(/^[A-Za-z0-9_-]{22}$/),
    clientNonce: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
    confirmations: confirmationsSchema,
    /** 自動確認で修正を求められたが、投稿者が自動判定に同意せず管理者の確認を求める */
    commentHumanReviewRequested: z.boolean().default(false),
    /** 匿名の投稿権の証明（Semaphore v4。D-26）。無い場合はサーバーが CREDENTIAL_REQUIRED を返す */
    credential: credentialProofSchema.optional(),
  })
  .strict()
  .superRefine((v, ctx) => {
    for (const issue of hardContradictions(v)) ctx.addIssue({ code: "custom", path: [issue.path], message: issue.message });
  });
export type CreateReviewInput = z.output<typeof createReviewSchema>;

export const managementSecretSchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/, "管理用シークレットの形式が正しくありません");

export const updateReviewSchema = reviewFieldsSchema
  .extend({
    managementSecret: managementSecretSchema,
    editVersion: z.number().int().min(1),
    commentHumanReviewRequested: z.boolean().default(false),
  })
  .strict()
  .superRefine((v, ctx) => {
    for (const issue of hardContradictions(v)) ctx.addIssue({ code: "custom", path: [issue.path], message: issue.message });
  });
export type UpdateReviewInput = z.output<typeof updateReviewSchema>;

export const moderateCommentSchema = z
  .object({ comment: commentSchema.refine((v): v is string => v !== null, { message: "自由記述が空です" }) })
  .strict();

export const manageReviewSchema = z.object({ managementSecret: managementSecretSchema }).strict();
