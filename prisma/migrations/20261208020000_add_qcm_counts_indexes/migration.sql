-- Hand-extracted pooler-safe migration (per AGENTS.md).
-- Adds missing FK/composite indexes on curriculum + questions tables to eliminate
-- 117k-row sequential scans on GET /api/questions/counts and POST /api/sessions,
-- plus a text_pattern_ops index so sitting_label prefix filters are index-sargable.

-- CreateIndex
CREATE INDEX "years_label_faculty_id_idx" ON "years"("label", "faculty_id");

-- CreateIndex
CREATE INDEX "modules_year_id_idx" ON "modules"("year_id");

-- CreateIndex
CREATE INDEX "units_module_id_idx" ON "units"("module_id");

-- CreateIndex
CREATE INDEX "questions_status_unit_id_idx" ON "questions"("status", "unit_id");

-- CreateIndex
CREATE INDEX "questions_status_category_idx" ON "questions"("status", "category");

-- CreateIndex (sargable prefix matching for Externat sittingFaculties filter)
CREATE INDEX "questions_sitting_label_pattern_idx" ON "questions"("sitting_label" text_pattern_ops);
