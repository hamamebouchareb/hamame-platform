-- Hand-written pooler-safe migration for AdQcmReward (unrelated live DB drift excluded).
-- CreateTable
CREATE TABLE "ad_qcm_rewards" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "transaction_id" TEXT NOT NULL,
    "reward_date" TEXT NOT NULL,
    "bonus_questions" INTEGER NOT NULL DEFAULT 15,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ad_qcm_rewards_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ad_qcm_rewards_transaction_id_key" ON "ad_qcm_rewards"("transaction_id");

-- CreateIndex
CREATE INDEX "ad_qcm_rewards_user_id_reward_date_idx" ON "ad_qcm_rewards"("user_id", "reward_date");

-- AddForeignKey
ALTER TABLE "ad_qcm_rewards" ADD CONSTRAINT "ad_qcm_rewards_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
