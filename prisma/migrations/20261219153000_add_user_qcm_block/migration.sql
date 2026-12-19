-- Pooler-safe additive migration: scoped QCM anti-scraping block fields on `users`
-- (excluding unrelated pre-existing DB drift per AGENTS.md migration policy).

-- AlterTable
ALTER TABLE "users"
  ADD COLUMN IF NOT EXISTS "qcm_blocked_at" TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS "qcm_blocked_reason" TEXT;
