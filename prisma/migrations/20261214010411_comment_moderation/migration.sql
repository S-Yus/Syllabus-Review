-- 自由記述の自動確認結果（本文・引用・修正案・時刻は保存しない）
-- CreateTable
CREATE TABLE "comment_moderations" (
    "review_id" UUID NOT NULL,
    "decision" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "categories" TEXT[],
    "severity" TEXT NOT NULL,
    "model_name" TEXT,
    "model_revision" TEXT,
    "prompt_version" TEXT NOT NULL,
    "policy_version" TEXT NOT NULL,
    "rules_version" TEXT NOT NULL,
    "human_review_requested" BOOLEAN NOT NULL DEFAULT false,
    "admin_verdict" TEXT,
    "admin_decision" TEXT,
    "admin_categories" TEXT[] DEFAULT ARRAY[]::TEXT[],

    CONSTRAINT "comment_moderations_pkey" PRIMARY KEY ("review_id")
);

-- CreateIndex
CREATE INDEX "comment_moderations_decision_idx" ON "comment_moderations"("decision");

-- CreateIndex
CREATE INDEX "comment_moderations_admin_verdict_idx" ON "comment_moderations"("admin_verdict");

-- AddForeignKey
ALTER TABLE "comment_moderations" ADD CONSTRAINT "comment_moderations_review_id_fkey" FOREIGN KEY ("review_id") REFERENCES "reviews"("id") ON DELETE CASCADE ON UPDATE CASCADE;
