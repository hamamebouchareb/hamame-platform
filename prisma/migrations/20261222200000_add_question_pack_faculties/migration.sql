-- Pooler-safe targeted migration: add multi-faculty pack sharing array + GIN index on questions.
-- Unrelated pre-existing schema drift intentionally excluded.
ALTER TABLE "questions" ADD COLUMN IF NOT EXISTS "pack_faculties" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
CREATE INDEX IF NOT EXISTS "questions_pack_faculties_gin_idx" ON "questions" USING GIN ("pack_faculties");
