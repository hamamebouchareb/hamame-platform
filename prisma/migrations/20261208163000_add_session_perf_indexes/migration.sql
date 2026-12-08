-- Pooler-safe composite indexes for session creation, completion, results, and history queries.
-- Pre-existing unrelated DB drift (resources FKs/indexes, lesson_attachments.file_url) intentionally excluded.

CREATE INDEX IF NOT EXISTS "clinical_case_parts_question_id_part_order_idx"
  ON "clinical_case_parts"("question_id", "part_order");

CREATE INDEX IF NOT EXISTS "study_sessions_user_id_started_at_idx"
  ON "study_sessions"("user_id", "started_at" DESC);

CREATE INDEX IF NOT EXISTS "session_questions_session_id_presented_order_idx"
  ON "session_questions"("session_id", "presented_order");

CREATE INDEX IF NOT EXISTS "session_questions_session_id_question_id_idx"
  ON "session_questions"("session_id", "question_id");

CREATE INDEX IF NOT EXISTS "attempts_session_question_id_answered_at_idx"
  ON "attempts"("session_question_id", "answered_at" DESC);
