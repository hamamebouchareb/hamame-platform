-- Pooler-safe migration: creates only `ai_explanation_cache` and its indexes
-- (excluding unrelated pre-existing DB drift per AGENTS.md migration policy).

-- CreateTable
CREATE TABLE "ai_explanation_cache" (
    "id" UUID NOT NULL,
    "question_id" UUID NOT NULL,
    "selection_key" TEXT NOT NULL,
    "explanation_json" JSONB NOT NULL,
    "model" TEXT NOT NULL,
    "hit_count" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "ai_explanation_cache_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ai_explanation_cache_question_id_idx" ON "ai_explanation_cache"("question_id");

-- CreateIndex
CREATE UNIQUE INDEX "ai_explanation_cache_question_id_selection_key_key" ON "ai_explanation_cache"("question_id", "selection_key");
