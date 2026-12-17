-- Pooler-safe indexes for dashboard progress, AI credits, and due-reviews queries.
-- Pre-existing unrelated DB drift (resources FKs/indexes, lesson_attachments.file_url) intentionally excluded.

CREATE INDEX IF NOT EXISTS "study_sessions_user_id_completed_at_idx"
  ON "study_sessions"("user_id", "completed_at");

CREATE INDEX IF NOT EXISTS "subscriptions_user_id_idx"
  ON "subscriptions"("user_id");

CREATE INDEX IF NOT EXISTS "review_queue_items_user_id_due_at_idx"
  ON "review_queue_items"("user_id", "due_at");
