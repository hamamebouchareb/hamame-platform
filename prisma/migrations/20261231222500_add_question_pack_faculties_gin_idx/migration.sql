-- Pooler-safe targeted migration: add Prisma-named GIN index on questions.pack_faculties
-- to accelerate pack_faculties array containment/overlap queries during POST /api/sessions.
-- Unrelated pre-existing schema drift intentionally excluded.
CREATE INDEX IF NOT EXISTS "questions_pack_faculties_idx" ON "questions" USING GIN ("pack_faculties");
