-- Hand-extracted from `prisma migrate diff` (pooler-safe pattern per AGENTS.md).
-- Unrelated pre-existing drift statements (resources FKs/indexes, lesson_attachments.file_url)
-- are intentionally excluded.

-- AlterTable
ALTER TABLE "questions" ADD COLUMN "external_id" TEXT,
ADD COLUMN "clinical_case_group_id" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "questions_external_id_key" ON "questions"("external_id");

-- CreateIndex
CREATE INDEX "questions_clinical_case_group_id_idx" ON "questions"("clinical_case_group_id");
