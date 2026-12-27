-- Additive-only migration: add optional model_answer for QROC reference answers
ALTER TABLE "questions" ADD COLUMN "model_answer" TEXT;
