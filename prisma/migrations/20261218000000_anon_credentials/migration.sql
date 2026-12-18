-- 匿名の投稿権（Semaphore v4）と学期ごとの発行記録（DECISIONS D-19・D-26）。どの表も時刻の列を持たない
-- CreateTable
CREATE TABLE "issuance_records" (
    "term" TEXT NOT NULL,
    "tag" TEXT NOT NULL,
    "count" INTEGER NOT NULL,

    CONSTRAINT "issuance_records_pkey" PRIMARY KEY ("term","tag")
);

-- CreateTable
CREATE TABLE "credential_members" (
    "term" TEXT NOT NULL,
    "leaf_index" INTEGER NOT NULL,
    "commitment" TEXT NOT NULL,

    CONSTRAINT "credential_members_pkey" PRIMARY KEY ("term","leaf_index")
);

-- CreateTable
CREATE TABLE "credential_roots" (
    "term" TEXT NOT NULL,
    "size" INTEGER NOT NULL,
    "root" TEXT NOT NULL,

    CONSTRAINT "credential_roots_pkey" PRIMARY KEY ("term","size")
);

-- CreateIndex
CREATE UNIQUE INDEX "credential_members_term_commitment_key" ON "credential_members"("term", "commitment");

-- CreateIndex
CREATE INDEX "credential_roots_term_root_idx" ON "credential_roots"("term", "root");


ALTER TABLE "issuance_records" ADD CONSTRAINT "issuance_records_count_check" CHECK ("count" > 0);
ALTER TABLE "credential_members" ADD CONSTRAINT "credential_members_leaf_index_check" CHECK ("leaf_index" >= 0);
