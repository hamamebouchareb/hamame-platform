-- Upgrade questions_status_unit_id_idx to a partial covering index for
-- approved questions so GET /api/questions/counts runs as a pure Index-Only Scan
-- (zero heap fetches for body_richtext/explanation_richtext pages).

CREATE INDEX "questions_approved_counts_covering_idx"
  ON "questions" ("unit_id")
  INCLUDE ("university_id", "type", "source", "exam_year", "sitting_label", "category", "subcategory", "period")
  WHERE "status" = 'approved';
