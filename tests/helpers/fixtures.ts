import type { ReviewFields } from "@/features/reviews/schema";
import type { ScoringContext } from "@/features/scoring";

/** 矛盾のない標準的な回答（架空） */
export function validFields(overrides: Partial<ReviewFields> = {}): ReviewFields {
  return {
    gpaBand: "FROM_3_0_TO_3_4",
    acquiredGrade: "A",
    enrollmentStatus: "COMPLETED",
    gradingStatus: "FINALIZED",
    observedFormat: "IN_PERSON",
    claimedDay: "UNKNOWN",
    claimedPeriod: null,
    claimedCampus: "UNKNOWN",
    attendanceFrequency: "MOST_CLASSES",
    attendanceMethods: ["LMS"],
    attendanceRequired: "REQUIRED",
    weeklyStudyTime: "HOUR_1_2",
    assignmentFrequency: "WEEKLY",
    assignmentTime: "HOUR_1_2",
    reportCount: 3,
    groupWorkFrequency: "RARELY",
    presentationCount: null,
    workloadRating: 3,
    perceivedDifficulty: 3,
    assessmentMethods: ["FINAL_EXAM", "REPORT"],
    midtermExam: "NO",
    finalExam: "YES",
    examFormats: ["WRITTEN"],
    midtermMaterialPolicy: "NO_EXAM",
    finalMaterialPolicy: "NOT_ALLOWED",
    assessmentWeights: null,
    assessmentWeightsExact: false,
    evaluationClarity: 4,
    comment: null,
    ...overrides,
  };
}

/** 参照データのない標準的な採点コンテキスト */
export function baseContext(overrides: Partial<ScoringContext> = {}): ScoringContext {
  return {
    offering: { metadataStatus: "VERIFIED", campus: "OMIYA", officialFormat: "IN_PERSON", schedules: [{ dayOfWeek: "MON", period: 2 }] },
    internal: { verifiedGradeReleaseDate: "2026-09-10", today: "2026-12-07" },
    reference: { weights: [], weeklyStudyMinutes: [], assignmentMinutes: [], difficulty: [], workload: [] },
    cohort: { baselineOverall: [0, 0, 0, 0, 0], recentOverall: [0, 0, 0, 0, 0], baselineByBand: {}, recentByBand: {} },
    behavior: { inputDurationSeconds: 180, secondsSinceLastSubmission: null, offeringSubmissionsLastHour: 0 },
    duplicates: { sameOffering: [], otherOfferingsRecent: [] },
    ...overrides,
  };
}
