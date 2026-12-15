-- Pooler-safe migration: DA (DZD) Pack Pricing, PricingSettings, Unified PromoCodes,
-- Student Referrals (Parrainage), and PackOrder table.
-- Pre-existing unrelated drift (resources FKs/indexes, lesson_attachments.file_url) intentionally excluded.

-- 1. Migrate pack_configs from Jetons to direct DZD (1m / 3m / 1y)
ALTER TABLE "pack_configs"
  ADD COLUMN IF NOT EXISTS "price_1m_dzd" INTEGER,
  ADD COLUMN IF NOT EXISTS "price_3m_dzd" INTEGER,
  ADD COLUMN IF NOT EXISTS "price_1y_dzd" INTEGER;

UPDATE "pack_configs"
SET
  "price_1m_dzd" = COALESCE("price_1m_dzd", "price_monthly_jetons" * 10),
  "price_3m_dzd" = COALESCE("price_3m_dzd", "price_semester_jetons" * 10),
  "price_1y_dzd" = COALESCE("price_1y_dzd", "price_annual_jetons" * 10)
WHERE "price_monthly_jetons" IS NOT NULL
   OR "price_semester_jetons" IS NOT NULL
   OR "price_annual_jetons" IS NOT NULL;

ALTER TABLE "pack_configs"
  DROP COLUMN IF EXISTS "price_monthly_jetons",
  DROP COLUMN IF EXISTS "price_semester_jetons",
  DROP COLUMN IF EXISTS "price_annual_jetons";

-- 2. Singleton PricingSettings table (group discount + student referral settings)
CREATE TABLE IF NOT EXISTS "pricing_settings" (
  "id" TEXT NOT NULL DEFAULT 'default',
  "group_enabled" BOOLEAN NOT NULL DEFAULT true,
  "group_min_size" INTEGER NOT NULL DEFAULT 4,
  "group_discount_percent" INTEGER NOT NULL DEFAULT 20,
  "referral_enabled" BOOLEAN NOT NULL DEFAULT true,
  "referral_discount_percent" INTEGER NOT NULL DEFAULT 10,
  "referral_reward_days" INTEGER NOT NULL DEFAULT 15,
  "referral_reward_ai_credits" INTEGER NOT NULL DEFAULT 20,
  "updated_by" UUID,
  "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "pricing_settings_pkey" PRIMARY KEY ("id")
);

INSERT INTO "pricing_settings" ("id") VALUES ('default') ON CONFLICT ("id") DO NOTHING;

-- 3. Student referral columns on users
ALTER TABLE "users"
  ADD COLUMN IF NOT EXISTS "referral_code" TEXT,
  ADD COLUMN IF NOT EXISTS "referred_by_id" UUID;

CREATE UNIQUE INDEX IF NOT EXISTS "users_referral_code_key" ON "users"("referral_code");

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'users_referred_by_id_fkey'
  ) THEN
    ALTER TABLE "users"
      ADD CONSTRAINT "users_referred_by_id_fkey"
      FOREIGN KEY ("referred_by_id") REFERENCES "users"("id")
      ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;

-- 4. Extend promo_codes for unified DZD/percent checkout discounts
ALTER TABLE "promo_codes"
  ALTER COLUMN "value" SET DEFAULT '{}'::jsonb;

ALTER TABLE "promo_codes"
  ADD COLUMN IF NOT EXISTS "discount_value" INTEGER,
  ADD COLUMN IF NOT EXISTS "is_active" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS "max_uses" INTEGER,
  ADD COLUMN IF NOT EXISTS "used_count" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "one_per_user" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS "allowed_pack_slugs" JSONB,
  ADD COLUMN IF NOT EXISTS "allowed_durations" JSONB,
  ADD COLUMN IF NOT EXISTS "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP;

-- 5. PackOrder table for direct DA (DZD) pack checkout & admin approval
CREATE TABLE IF NOT EXISTS "pack_orders" (
  "id" UUID NOT NULL,
  "order_ref" TEXT NOT NULL,
  "user_id" UUID NOT NULL,
  "pack_slug" TEXT NOT NULL,
  "faculty_id" UUID,
  "year_id" UUID,
  "duration" TEXT NOT NULL,
  "payment_method" TEXT NOT NULL,
  "original_price_dzd" INTEGER NOT NULL,
  "discount_dzd" INTEGER NOT NULL DEFAULT 0,
  "final_price_dzd" INTEGER NOT NULL,
  "discount_reason" TEXT,
  "promo_code_id" UUID,
  "referral_user_id" UUID,
  "referral_rewarded_at" TIMESTAMPTZ,
  "group_member_ids" JSONB,
  "group_member_emails" JSONB,
  "receipt_url" TEXT,
  "receipt_mime" TEXT,
  "provider_checkout_id" TEXT,
  "checkout_url" TEXT,
  "status" TEXT NOT NULL DEFAULT 'pending',
  "decision_note" TEXT,
  "decided_by" UUID,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "approved_at" TIMESTAMPTZ,
  "rejected_at" TIMESTAMPTZ,

  CONSTRAINT "pack_orders_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "pack_orders_order_ref_key" ON "pack_orders"("order_ref");
CREATE UNIQUE INDEX IF NOT EXISTS "pack_orders_provider_checkout_id_key" ON "pack_orders"("provider_checkout_id");
CREATE INDEX IF NOT EXISTS "pack_orders_user_id_created_at_idx" ON "pack_orders"("user_id", "created_at");
CREATE INDEX IF NOT EXISTS "pack_orders_status_created_at_idx" ON "pack_orders"("status", "created_at");
CREATE INDEX IF NOT EXISTS "pack_orders_promo_code_id_idx" ON "pack_orders"("promo_code_id");
CREATE INDEX IF NOT EXISTS "pack_orders_referral_user_id_idx" ON "pack_orders"("referral_user_id");

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'pack_orders_user_id_fkey') THEN
    ALTER TABLE "pack_orders"
      ADD CONSTRAINT "pack_orders_user_id_fkey"
      FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'pack_orders_promo_code_id_fkey') THEN
    ALTER TABLE "pack_orders"
      ADD CONSTRAINT "pack_orders_promo_code_id_fkey"
      FOREIGN KEY ("promo_code_id") REFERENCES "promo_codes"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'pack_orders_referral_user_id_fkey') THEN
    ALTER TABLE "pack_orders"
      ADD CONSTRAINT "pack_orders_referral_user_id_fkey"
      FOREIGN KEY ("referral_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'pack_orders_decided_by_fkey') THEN
    ALTER TABLE "pack_orders"
      ADD CONSTRAINT "pack_orders_decided_by_fkey"
      FOREIGN KEY ("decided_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'pack_orders_faculty_id_fkey') THEN
    ALTER TABLE "pack_orders"
      ADD CONSTRAINT "pack_orders_faculty_id_fkey"
      FOREIGN KEY ("faculty_id") REFERENCES "faculties"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'pack_orders_year_id_fkey') THEN
    ALTER TABLE "pack_orders"
      ADD CONSTRAINT "pack_orders_year_id_fkey"
      FOREIGN KEY ("year_id") REFERENCES "years"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;
