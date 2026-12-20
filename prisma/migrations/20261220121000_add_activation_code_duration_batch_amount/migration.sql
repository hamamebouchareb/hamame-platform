-- Pooler-safe additive migration: custom duration, revenue amount, note, and batch label on `activation_codes`
-- (excluding unrelated pre-existing DB drift on `resources` per AGENTS.md migration policy).

-- AlterTable
ALTER TABLE "activation_codes"
  ADD COLUMN IF NOT EXISTS "duration_days" INTEGER NOT NULL DEFAULT 30,
  ADD COLUMN IF NOT EXISTS "amount_dzd" DECIMAL(10,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "note" VARCHAR(200),
  ADD COLUMN IF NOT EXISTS "batch_label" VARCHAR(80);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "activation_codes_batch_label_idx" ON "activation_codes"("batch_label");
