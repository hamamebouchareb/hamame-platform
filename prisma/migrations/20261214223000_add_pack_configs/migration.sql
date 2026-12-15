-- Pooler-safe migration: only creates the new pack_configs table.
-- Pre-existing unrelated drift (resources FKs/indexes, lesson_attachments.file_url) intentionally excluded.

-- CreateTable
CREATE TABLE "pack_configs" (
    "id" UUID NOT NULL,
    "config_key" TEXT NOT NULL,
    "access_mode" TEXT NOT NULL DEFAULT 'premium',
    "price_monthly_jetons" INTEGER,
    "price_semester_jetons" INTEGER,
    "price_annual_jetons" INTEGER,
    "updated_by" UUID,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "pack_configs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "pack_configs_config_key_key" ON "pack_configs"("config_key");
