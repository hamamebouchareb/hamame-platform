-- Pooler-safe migration: add granular Pack and UserPack tables for unified entitlement gating.
-- Pre-existing unrelated DB drift intentionally excluded.

CREATE TABLE IF NOT EXISTS "packs" (
  "id" UUID NOT NULL,
  "slug" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "description" TEXT,
  "price_dzd" INTEGER NOT NULL DEFAULT 0,
  "is_free_annales" BOOLEAN NOT NULL DEFAULT false,
  "track" TEXT,
  "year_id" UUID,
  "module_ids" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  "sitting_faculty" TEXT,
  "is_active" BOOLEAN NOT NULL DEFAULT true,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ NOT NULL,

  CONSTRAINT "packs_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "packs_slug_key" ON "packs"("slug");
CREATE INDEX IF NOT EXISTS "packs_is_active_is_free_annales_idx" ON "packs"("is_active", "is_free_annales");
CREATE INDEX IF NOT EXISTS "packs_sitting_faculty_idx" ON "packs"("sitting_faculty");

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'packs_year_id_fkey') THEN
    ALTER TABLE "packs" ADD CONSTRAINT "packs_year_id_fkey"
      FOREIGN KEY ("year_id") REFERENCES "years"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS "user_packs" (
  "id" UUID NOT NULL,
  "user_id" UUID NOT NULL,
  "pack_id" UUID NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'active',
  "starts_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "expires_at" TIMESTAMPTZ,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "user_packs_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "user_packs_user_id_pack_id_key" ON "user_packs"("user_id", "pack_id");
CREATE INDEX IF NOT EXISTS "user_packs_user_id_status_idx" ON "user_packs"("user_id", "status");

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'user_packs_user_id_fkey') THEN
    ALTER TABLE "user_packs" ADD CONSTRAINT "user_packs_user_id_fkey"
      FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'user_packs_pack_id_fkey') THEN
    ALTER TABLE "user_packs" ADD CONSTRAINT "user_packs_pack_id_fkey"
      FOREIGN KEY ("pack_id") REFERENCES "packs"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;
