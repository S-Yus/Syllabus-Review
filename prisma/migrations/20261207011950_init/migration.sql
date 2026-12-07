-- CreateEnum
CREATE TYPE "Semester" AS ENUM ('SPRING', 'AUTUMN', 'SPRING_FIRST', 'SPRING_SECOND', 'AUTUMN_FIRST', 'AUTUMN_SECOND', 'FULL_YEAR', 'INTENSIVE', 'OTHER');

-- CreateEnum
CREATE TYPE "Campus" AS ENUM ('OMIYA', 'TOYOSU', 'OTHER');

-- CreateEnum
CREATE TYPE "CourseType" AS ENUM ('LECTURE', 'SEMINAR', 'EXPERIMENT', 'PRACTICUM', 'OTHER');

-- CreateEnum
CREATE TYPE "ClassFormat" AS ENUM ('IN_PERSON', 'ONLINE_LIVE', 'ON_DEMAND', 'HYBRID', 'OTHER', 'UNKNOWN');

-- CreateEnum
CREATE TYPE "MetadataStatus" AS ENUM ('VERIFIED', 'UNVERIFIED', 'STALE', 'CONFLICT');

-- CreateEnum
CREATE TYPE "GradingScheme" AS ENUM ('UNDERGRADUATE_SABCDF', 'GRADUATE', 'PASS_FAIL', 'OTHER');

-- CreateEnum
CREATE TYPE "DayOfWeek" AS ENUM ('MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT', 'SUN', 'UNSPECIFIED');

-- CreateEnum
CREATE TYPE "GpaBand" AS ENUM ('BELOW_2_0', 'FROM_2_0_TO_2_4', 'FROM_2_5_TO_2_9', 'FROM_3_0_TO_3_4', 'FROM_3_5_TO_4_0', 'NO_GPA', 'UNDISCLOSED');

-- CreateEnum
CREATE TYPE "AcquiredGrade" AS ENUM ('S', 'A', 'B', 'C', 'D', 'F', 'FAIL_UNSPECIFIED', 'PENDING', 'CREDIT_RECOGNIZED', 'NOT_APPLICABLE');

-- CreateEnum
CREATE TYPE "EnrollmentStatus" AS ENUM ('COMPLETED', 'WITHDREW', 'IN_PROGRESS');

-- CreateEnum
CREATE TYPE "GradingStatus" AS ENUM ('FINALIZED', 'NOT_YET', 'UNKNOWN');

-- CreateEnum
CREATE TYPE "AttendanceFrequency" AS ENUM ('EVERY_CLASS', 'MOST_CLASSES', 'IRREGULAR', 'NONE', 'UNKNOWN');

-- CreateEnum
CREATE TYPE "AttendanceMethod" AS ENUM ('LMS', 'ROLL_CALL', 'ATTENDANCE_SHEET', 'IN_CLASS_TASK', 'QUIZ', 'QR_CODE', 'NONE', 'OTHER', 'UNKNOWN');

-- CreateEnum
CREATE TYPE "AttendanceRequirement" AS ENUM ('REQUIRED', 'OPTIONAL', 'UNKNOWN');

-- CreateEnum
CREATE TYPE "AssignmentFrequency" AS ENUM ('EVERY_CLASS', 'WEEKLY', 'BIWEEKLY', 'MONTHLY', 'FEW_PER_TERM', 'NONE', 'UNKNOWN');

-- CreateEnum
CREATE TYPE "TimeBand" AS ENUM ('MIN_0_30', 'MIN_30_60', 'HOUR_1_2', 'HOUR_2_4', 'HOUR_4_6', 'HOUR_6_PLUS', 'UNKNOWN');

-- CreateEnum
CREATE TYPE "ActivityFrequency" AS ENUM ('OFTEN', 'SOMETIMES', 'RARELY', 'NONE', 'UNKNOWN');

-- CreateEnum
CREATE TYPE "AssessmentMethod" AS ENUM ('MIDTERM_EXAM', 'FINAL_EXAM', 'QUIZ', 'REPORT', 'ASSIGNMENT', 'PRESENTATION', 'GROUP_WORK', 'LAB', 'PARTICIPATION', 'OTHER', 'UNKNOWN');

-- CreateEnum
CREATE TYPE "YesNoUnknown" AS ENUM ('YES', 'NO', 'UNKNOWN');

-- CreateEnum
CREATE TYPE "ExamFormat" AS ENUM ('WRITTEN', 'MULTIPLE_CHOICE', 'ORAL', 'COMPUTER_BASED', 'TAKE_HOME', 'OTHER', 'UNKNOWN');

-- CreateEnum
CREATE TYPE "MaterialPolicy" AS ENUM ('NOT_ALLOWED', 'SPECIFIED_ONLY', 'HANDWRITTEN_NOTES', 'TEXTBOOK', 'UNRESTRICTED', 'NO_EXAM', 'UNKNOWN');

-- CreateEnum
CREATE TYPE "CommentStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED');

-- CreateEnum
CREATE TYPE "ReviewStatus" AS ENUM ('PENDING', 'PUBLISHED', 'REJECTED', 'HIDDEN', 'DELETED');

-- CreateEnum
CREATE TYPE "FlagType" AS ENUM ('METADATA_MISMATCH', 'METADATA_UNKNOWN', 'DUPLICATE_TEXT', 'RAPID_SUBMISSION', 'SHORT_INPUT_DURATION', 'STATISTICAL_OUTLIER', 'COHORT_DISTRIBUTION_SHIFT', 'INTERNAL_CONTRADICTION', 'PERSONAL_INFORMATION', 'COPYRIGHT_RISK', 'EXAM_CONTENT_RISK', 'HARASSMENT', 'COORDINATED_ABUSE', 'USER_REPORT');

-- CreateEnum
CREATE TYPE "Severity" AS ENUM ('INFO', 'LOW', 'MEDIUM', 'HIGH', 'CRITICAL');

-- CreateEnum
CREATE TYPE "ResolutionStatus" AS ENUM ('OPEN', 'CONFIRMED', 'DISMISSED');

-- CreateEnum
CREATE TYPE "ReportReason" AS ENUM ('OUTDATED', 'INACCURATE', 'WRONG_COURSE', 'DEFAMATION', 'PERSONAL_INFORMATION', 'COPYRIGHT', 'EXAM_MISCONDUCT', 'RIGHTS_INFRINGEMENT', 'OTHER');

-- CreateEnum
CREATE TYPE "ReportStatus" AS ENUM ('OPEN', 'ACTION_TAKEN', 'DISMISSED');

-- CreateEnum
CREATE TYPE "StatisticsScope" AS ENUM ('OFFERING', 'COURSE_CROSS_YEAR');

-- CreateEnum
CREATE TYPE "StatisticsLayer" AS ENUM ('INTERNAL', 'PUBLIC');

-- CreateEnum
CREATE TYPE "PrivacyStatus" AS ENUM ('PUBLISHED', 'SUPPRESSED');

-- CreateEnum
CREATE TYPE "ImportStatus" AS ENUM ('APPLIED', 'ROLLED_BACK', 'FAILED');

-- CreateEnum
CREATE TYPE "ChangeFlag" AS ENUM ('INSTRUCTOR_CHANGED', 'ASSESSMENT_CHANGED', 'CONTENT_CHANGED');

-- CreateEnum
CREATE TYPE "RightsRequestStatus" AS ENUM ('OPEN', 'IN_PROGRESS', 'CLOSED');

-- CreateTable
CREATE TABLE "departments" (
    "id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "faculty_name" TEXT NOT NULL,
    "department_name" TEXT NOT NULL,
    "valid_from_year" INTEGER NOT NULL,
    "valid_to_year" INTEGER,
    "is_active" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "departments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "courses" (
    "id" UUID NOT NULL,
    "course_code" TEXT NOT NULL,
    "name_ja" TEXT NOT NULL,
    "name_en" TEXT,
    "department_id" UUID NOT NULL,
    "credits" DECIMAL(3,1) NOT NULL,
    "course_type" "CourseType" NOT NULL,
    "source_url" TEXT,
    "source_updated_at" DATE,
    "is_active" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "courses_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "instructors" (
    "id" UUID NOT NULL,
    "display_name" TEXT NOT NULL,
    "department_id" UUID,
    "source_url" TEXT,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "external_key" TEXT NOT NULL,

    CONSTRAINT "instructors_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "course_offerings" (
    "id" UUID NOT NULL,
    "course_id" UUID NOT NULL,
    "academic_year" INTEGER NOT NULL,
    "semester" "Semester" NOT NULL,
    "section_code" TEXT NOT NULL,
    "campus" "Campus" NOT NULL,
    "official_format" "ClassFormat",
    "start_date" DATE NOT NULL,
    "end_date" DATE NOT NULL,
    "grade_release_date" DATE,
    "grading_scheme" "GradingScheme" NOT NULL DEFAULT 'UNDERGRADUATE_SABCDF',
    "syllabus_url" TEXT,
    "metadata_status" "MetadataStatus" NOT NULL DEFAULT 'UNVERIFIED',
    "metadata_version" INTEGER NOT NULL DEFAULT 1,
    "verified_at" TIMESTAMP(3),

    CONSTRAINT "course_offerings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "offering_instructors" (
    "offering_id" UUID NOT NULL,
    "instructor_id" UUID NOT NULL,
    "role" TEXT NOT NULL DEFAULT 'PRIMARY',

    CONSTRAINT "offering_instructors_pkey" PRIMARY KEY ("offering_id","instructor_id")
);

-- CreateTable
CREATE TABLE "offering_schedules" (
    "id" UUID NOT NULL,
    "offering_id" UUID NOT NULL,
    "day_of_week" "DayOfWeek" NOT NULL,
    "period" INTEGER,
    "note" TEXT,

    CONSTRAINT "offering_schedules_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "offering_metadata" (
    "offering_id" UUID NOT NULL,
    "official_assessment_weights" JSONB,
    "change_flags" "ChangeFlag"[],
    "exclude_from_cross_year" BOOLEAN NOT NULL DEFAULT false,
    "note" TEXT,

    CONSTRAINT "offering_metadata_pkey" PRIMARY KEY ("offering_id")
);

-- CreateTable
CREATE TABLE "reviews" (
    "id" UUID NOT NULL,
    "offering_id" UUID NOT NULL,
    "gpa_band" "GpaBand" NOT NULL,
    "acquired_grade" "AcquiredGrade" NOT NULL,
    "enrollment_status" "EnrollmentStatus" NOT NULL,
    "grading_status" "GradingStatus" NOT NULL,
    "observed_format" "ClassFormat" NOT NULL,
    "schema_version" INTEGER NOT NULL,
    "attendance_frequency" "AttendanceFrequency" NOT NULL,
    "attendance_methods" "AttendanceMethod"[],
    "attendance_required" "AttendanceRequirement" NOT NULL,
    "weekly_study_time" "TimeBand" NOT NULL,
    "assignment_frequency" "AssignmentFrequency" NOT NULL,
    "assignment_time" "TimeBand" NOT NULL,
    "report_count" INTEGER,
    "group_work_frequency" "ActivityFrequency" NOT NULL,
    "presentation_count" INTEGER,
    "workload_rating" INTEGER,
    "perceived_difficulty" INTEGER,
    "assessment_methods" "AssessmentMethod"[],
    "midterm_exam" "YesNoUnknown" NOT NULL,
    "final_exam" "YesNoUnknown" NOT NULL,
    "exam_formats" "ExamFormat"[],
    "midterm_material_policy" "MaterialPolicy" NOT NULL,
    "final_material_policy" "MaterialPolicy" NOT NULL,
    "assessment_weights" JSONB,
    "assessment_weights_exact" BOOLEAN NOT NULL DEFAULT false,
    "evaluation_clarity" INTEGER,
    "comment" VARCHAR(1200),
    "comment_status" "CommentStatus",
    "status" "ReviewStatus" NOT NULL,
    "quality_score" INTEGER NOT NULL,
    "scoring_version" TEXT NOT NULL,
    "metadata_version" INTEGER NOT NULL,
    "created_date" DATE NOT NULL,
    "updated_date" DATE NOT NULL,
    "edit_version" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "reviews_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "review_flags" (
    "id" UUID NOT NULL,
    "review_id" UUID NOT NULL,
    "flag_type" "FlagType" NOT NULL,
    "severity" "Severity" NOT NULL,
    "reason_code" TEXT NOT NULL,
    "penalty" INTEGER NOT NULL DEFAULT 0,
    "detector_version" TEXT NOT NULL,
    "resolution_status" "ResolutionStatus" NOT NULL DEFAULT 'OPEN',
    "resolved_date" DATE,

    CONSTRAINT "review_flags_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "review_submission_keys" (
    "offering_id" UUID NOT NULL,
    "nullifier_hash" TEXT NOT NULL,
    "expires_date" DATE NOT NULL,

    CONSTRAINT "review_submission_keys_pkey" PRIMARY KEY ("offering_id","nullifier_hash")
);

-- CreateTable
CREATE TABLE "review_receipts" (
    "review_id" UUID NOT NULL,
    "receipt_hash" TEXT NOT NULL,
    "revoked" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "review_receipts_pkey" PRIMARY KEY ("review_id")
);

-- CreateTable
CREATE TABLE "reports" (
    "id" UUID NOT NULL,
    "review_id" UUID,
    "offering_id" UUID NOT NULL,
    "reason" "ReportReason" NOT NULL,
    "description" VARCHAR(2000),
    "status" "ReportStatus" NOT NULL DEFAULT 'OPEN',
    "created_date" DATE NOT NULL,
    "resolved_date" DATE,

    CONSTRAINT "reports_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "report_submission_keys" (
    "target_key" TEXT NOT NULL,
    "nullifier_hash" TEXT NOT NULL,
    "expires_date" DATE NOT NULL,

    CONSTRAINT "report_submission_keys_pkey" PRIMARY KEY ("target_key","nullifier_hash")
);

-- CreateTable
CREATE TABLE "course_statistics" (
    "id" UUID NOT NULL,
    "stat_key" TEXT NOT NULL,
    "scope" "StatisticsScope" NOT NULL,
    "layer" "StatisticsLayer" NOT NULL,
    "offering_id" UUID,
    "course_id" UUID NOT NULL,
    "academic_year" INTEGER,
    "gpa_band" "GpaBand",
    "review_count" INTEGER NOT NULL,
    "effective_sample_size" DOUBLE PRECISION NOT NULL,
    "weighted_workload" DOUBLE PRECISION,
    "weighted_difficulty" DOUBLE PRECISION,
    "grade_distribution" JSONB,
    "assessment_distribution" JSONB,
    "payload" JSONB NOT NULL,
    "snapshot_version" INTEGER NOT NULL,
    "calculated_date" DATE NOT NULL,
    "privacy_status" "PrivacyStatus" NOT NULL,
    "algorithm_version" TEXT NOT NULL,

    CONSTRAINT "course_statistics_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "master_import_batches" (
    "id" UUID NOT NULL,
    "source_name" TEXT NOT NULL,
    "file_sha256" TEXT NOT NULL,
    "row_count" INTEGER NOT NULL,
    "status" "ImportStatus" NOT NULL,
    "summary" JSONB NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "rolled_back_at" TIMESTAMP(3),

    CONSTRAINT "master_import_batches_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "master_import_changes" (
    "id" UUID NOT NULL,
    "batch_id" UUID NOT NULL,
    "seq" INTEGER NOT NULL,
    "entity" TEXT NOT NULL,
    "entity_id" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "before" JSONB,
    "after" JSONB,

    CONSTRAINT "master_import_changes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "admin_users" (
    "id" UUID NOT NULL,
    "username" TEXT NOT NULL,
    "display_name" TEXT NOT NULL,
    "disabled" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "admin_users_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "admin_credentials" (
    "id" TEXT NOT NULL,
    "admin_id" UUID NOT NULL,
    "public_key" BYTEA NOT NULL,
    "counter" BIGINT NOT NULL,
    "transports" TEXT[],
    "device_type" TEXT NOT NULL,
    "backed_up" BOOLEAN NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_used_at" TIMESTAMP(3),

    CONSTRAINT "admin_credentials_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "admin_enrollment_tokens" (
    "id" UUID NOT NULL,
    "admin_id" UUID NOT NULL,
    "token_hash" TEXT NOT NULL,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "used_at" TIMESTAMP(3),

    CONSTRAINT "admin_enrollment_tokens_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "moderation_actions" (
    "id" UUID NOT NULL,
    "admin_id" UUID NOT NULL,
    "target_type" TEXT NOT NULL,
    "target_id" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "reason_code" TEXT NOT NULL,
    "note" VARCHAR(1000),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "moderation_actions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "system_settings" (
    "key" TEXT NOT NULL,
    "value" JSONB NOT NULL,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "system_settings_pkey" PRIMARY KEY ("key")
);

-- CreateTable
CREATE TABLE "rights_requests" (
    "id" UUID NOT NULL,
    "contact_name" VARCHAR(200) NOT NULL,
    "contact_email" VARCHAR(320) NOT NULL,
    "relationship" VARCHAR(200) NOT NULL,
    "target_url" VARCHAR(500),
    "description" VARCHAR(4000) NOT NULL,
    "status" "RightsRequestStatus" NOT NULL DEFAULT 'OPEN',
    "created_date" DATE NOT NULL,
    "closed_date" DATE,
    "purge_after" DATE NOT NULL,

    CONSTRAINT "rights_requests_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "departments_code_valid_from_year_key" ON "departments"("code", "valid_from_year");

-- CreateIndex
CREATE INDEX "courses_course_code_idx" ON "courses"("course_code");

-- CreateIndex
CREATE INDEX "courses_name_ja_idx" ON "courses"("name_ja");

-- CreateIndex
CREATE UNIQUE INDEX "courses_course_code_department_id_key" ON "courses"("course_code", "department_id");

-- CreateIndex
CREATE UNIQUE INDEX "instructors_external_key_key" ON "instructors"("external_key");

-- CreateIndex
CREATE INDEX "instructors_display_name_idx" ON "instructors"("display_name");

-- CreateIndex
CREATE INDEX "course_offerings_academic_year_semester_idx" ON "course_offerings"("academic_year", "semester");

-- CreateIndex
CREATE UNIQUE INDEX "course_offerings_course_id_academic_year_semester_section_c_key" ON "course_offerings"("course_id", "academic_year", "semester", "section_code");

-- CreateIndex
CREATE INDEX "offering_instructors_instructor_id_idx" ON "offering_instructors"("instructor_id");

-- CreateIndex
CREATE INDEX "offering_schedules_offering_id_idx" ON "offering_schedules"("offering_id");

-- CreateIndex
CREATE INDEX "offering_schedules_day_of_week_period_idx" ON "offering_schedules"("day_of_week", "period");

-- CreateIndex
CREATE INDEX "reviews_offering_id_status_idx" ON "reviews"("offering_id", "status");

-- CreateIndex
CREATE INDEX "reviews_created_date_idx" ON "reviews"("created_date");

-- CreateIndex
CREATE INDEX "review_flags_review_id_idx" ON "review_flags"("review_id");

-- CreateIndex
CREATE INDEX "review_flags_flag_type_resolution_status_idx" ON "review_flags"("flag_type", "resolution_status");

-- CreateIndex
CREATE INDEX "review_submission_keys_expires_date_idx" ON "review_submission_keys"("expires_date");

-- CreateIndex
CREATE UNIQUE INDEX "review_receipts_receipt_hash_key" ON "review_receipts"("receipt_hash");

-- CreateIndex
CREATE INDEX "reports_status_idx" ON "reports"("status");

-- CreateIndex
CREATE INDEX "reports_offering_id_idx" ON "reports"("offering_id");

-- CreateIndex
CREATE INDEX "report_submission_keys_expires_date_idx" ON "report_submission_keys"("expires_date");

-- CreateIndex
CREATE UNIQUE INDEX "course_statistics_stat_key_key" ON "course_statistics"("stat_key");

-- CreateIndex
CREATE INDEX "course_statistics_offering_id_layer_idx" ON "course_statistics"("offering_id", "layer");

-- CreateIndex
CREATE INDEX "course_statistics_course_id_layer_idx" ON "course_statistics"("course_id", "layer");

-- CreateIndex
CREATE INDEX "master_import_changes_batch_id_seq_idx" ON "master_import_changes"("batch_id", "seq");

-- CreateIndex
CREATE UNIQUE INDEX "admin_users_username_key" ON "admin_users"("username");

-- CreateIndex
CREATE INDEX "admin_credentials_admin_id_idx" ON "admin_credentials"("admin_id");

-- CreateIndex
CREATE UNIQUE INDEX "admin_enrollment_tokens_token_hash_key" ON "admin_enrollment_tokens"("token_hash");

-- CreateIndex
CREATE INDEX "moderation_actions_created_at_idx" ON "moderation_actions"("created_at");

-- CreateIndex
CREATE INDEX "moderation_actions_target_type_target_id_idx" ON "moderation_actions"("target_type", "target_id");

-- CreateIndex
CREATE INDEX "rights_requests_purge_after_idx" ON "rights_requests"("purge_after");

-- AddForeignKey
ALTER TABLE "courses" ADD CONSTRAINT "courses_department_id_fkey" FOREIGN KEY ("department_id") REFERENCES "departments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "instructors" ADD CONSTRAINT "instructors_department_id_fkey" FOREIGN KEY ("department_id") REFERENCES "departments"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "course_offerings" ADD CONSTRAINT "course_offerings_course_id_fkey" FOREIGN KEY ("course_id") REFERENCES "courses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "offering_instructors" ADD CONSTRAINT "offering_instructors_offering_id_fkey" FOREIGN KEY ("offering_id") REFERENCES "course_offerings"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "offering_instructors" ADD CONSTRAINT "offering_instructors_instructor_id_fkey" FOREIGN KEY ("instructor_id") REFERENCES "instructors"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "offering_schedules" ADD CONSTRAINT "offering_schedules_offering_id_fkey" FOREIGN KEY ("offering_id") REFERENCES "course_offerings"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "offering_metadata" ADD CONSTRAINT "offering_metadata_offering_id_fkey" FOREIGN KEY ("offering_id") REFERENCES "course_offerings"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "reviews" ADD CONSTRAINT "reviews_offering_id_fkey" FOREIGN KEY ("offering_id") REFERENCES "course_offerings"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "review_flags" ADD CONSTRAINT "review_flags_review_id_fkey" FOREIGN KEY ("review_id") REFERENCES "reviews"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "review_submission_keys" ADD CONSTRAINT "review_submission_keys_offering_id_fkey" FOREIGN KEY ("offering_id") REFERENCES "course_offerings"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "review_receipts" ADD CONSTRAINT "review_receipts_review_id_fkey" FOREIGN KEY ("review_id") REFERENCES "reviews"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "reports" ADD CONSTRAINT "reports_review_id_fkey" FOREIGN KEY ("review_id") REFERENCES "reviews"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "reports" ADD CONSTRAINT "reports_offering_id_fkey" FOREIGN KEY ("offering_id") REFERENCES "course_offerings"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "course_statistics" ADD CONSTRAINT "course_statistics_offering_id_fkey" FOREIGN KEY ("offering_id") REFERENCES "course_offerings"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "course_statistics" ADD CONSTRAINT "course_statistics_course_id_fkey" FOREIGN KEY ("course_id") REFERENCES "courses"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "master_import_changes" ADD CONSTRAINT "master_import_changes_batch_id_fkey" FOREIGN KEY ("batch_id") REFERENCES "master_import_batches"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "admin_credentials" ADD CONSTRAINT "admin_credentials_admin_id_fkey" FOREIGN KEY ("admin_id") REFERENCES "admin_users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "admin_enrollment_tokens" ADD CONSTRAINT "admin_enrollment_tokens_admin_id_fkey" FOREIGN KEY ("admin_id") REFERENCES "admin_users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "moderation_actions" ADD CONSTRAINT "moderation_actions_admin_id_fkey" FOREIGN KEY ("admin_id") REFERENCES "admin_users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- =============================================================================
-- CHECK constraints (Prisma does not model these; maintained by hand)
-- =============================================================================
ALTER TABLE "reviews"
  ADD CONSTRAINT "reviews_workload_rating_range" CHECK ("workload_rating" IS NULL OR "workload_rating" BETWEEN 1 AND 5),
  ADD CONSTRAINT "reviews_perceived_difficulty_range" CHECK ("perceived_difficulty" IS NULL OR "perceived_difficulty" BETWEEN 1 AND 5),
  ADD CONSTRAINT "reviews_evaluation_clarity_range" CHECK ("evaluation_clarity" IS NULL OR "evaluation_clarity" BETWEEN 1 AND 5),
  ADD CONSTRAINT "reviews_report_count_range" CHECK ("report_count" IS NULL OR "report_count" BETWEEN 0 AND 50),
  ADD CONSTRAINT "reviews_presentation_count_range" CHECK ("presentation_count" IS NULL OR "presentation_count" BETWEEN 0 AND 30),
  ADD CONSTRAINT "reviews_quality_score_range" CHECK ("quality_score" BETWEEN 0 AND 100),
  ADD CONSTRAINT "reviews_edit_version_positive" CHECK ("edit_version" >= 1),
  ADD CONSTRAINT "reviews_comment_status_consistency" CHECK (("comment" IS NULL) = ("comment_status" IS NULL)),
  ADD CONSTRAINT "reviews_dates_order" CHECK ("updated_date" >= "created_date");

ALTER TABLE "course_offerings"
  ADD CONSTRAINT "course_offerings_year_range" CHECK ("academic_year" BETWEEN 1949 AND 2200),
  ADD CONSTRAINT "course_offerings_dates_order" CHECK ("end_date" >= "start_date"),
  ADD CONSTRAINT "course_offerings_metadata_version_positive" CHECK ("metadata_version" >= 1);

ALTER TABLE "courses"
  ADD CONSTRAINT "courses_credits_range" CHECK ("credits" >= 0 AND "credits" <= 30);

ALTER TABLE "departments"
  ADD CONSTRAINT "departments_valid_years" CHECK ("valid_to_year" IS NULL OR "valid_to_year" >= "valid_from_year");

ALTER TABLE "offering_schedules"
  ADD CONSTRAINT "offering_schedules_period_range" CHECK ("period" IS NULL OR "period" BETWEEN 1 AND 10);

ALTER TABLE "review_flags"
  ADD CONSTRAINT "review_flags_penalty_range" CHECK ("penalty" BETWEEN 0 AND 100);

ALTER TABLE "course_statistics"
  ADD CONSTRAINT "course_statistics_counts" CHECK ("review_count" >= 0 AND "effective_sample_size" >= 0);

-- 検索用（部分一致検索に pg_trgm を利用）
CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE INDEX "courses_name_ja_trgm_idx" ON "courses" USING gin ("name_ja" gin_trgm_ops);
CREATE INDEX "courses_course_code_trgm_idx" ON "courses" USING gin ("course_code" gin_trgm_ops);
CREATE INDEX "instructors_display_name_trgm_idx" ON "instructors" USING gin ("display_name" gin_trgm_ops);
