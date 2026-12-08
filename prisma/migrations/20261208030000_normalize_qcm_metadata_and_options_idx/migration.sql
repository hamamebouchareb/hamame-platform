-- Pooler-safe metadata normalization & missing FK index migration.
-- 1. Add missing FK index on question_options(question_id) (541k rows).
CREATE INDEX "question_options_question_id_idx" ON "question_options"("question_id");

-- 2. Hide orphaned verification/test fixtures so bogus exam_year=1900 and test strings
--    never surface in student counts or exam-year chips.
UPDATE "questions"
SET "status" = 'rejected'
WHERE "id" IN (
  'c40254ce-6440-440e-8c92-05d3fdbed138'::uuid,
  '4cc90b8d-5652-457a-a9d0-c2908c67f936'::uuid,
  '62a15bd9-1d10-4640-9509-c63182bfd675'::uuid
);

-- 3. Backfill category/subcategory on the 7 remaining approved Year 1 seed rows that had NULL category.
UPDATE "questions"
SET "category" = 'Physiologie',
    "subcategory" = COALESCE("subcategory", 'Physiologie cardiaque')
WHERE "status" = 'approved'
  AND ("category" IS NULL OR btrim("category") = '')
  AND "unit_id" = '00000000-0000-0000-0000-000000000040'::uuid;

-- 4. Unify Résidanat category variants onto canonical residanat-taxonomy.ts labels.
UPDATE "questions" q
SET "category" = CASE q."category"
  WHEN 'Anatomie Pathologique' THEN 'Anatomie et cytologie pathologiques'
  WHEN 'Appareil cardio-respiratoire' THEN 'Appareil cardio-respiratoire (2e année)'
  WHEN 'Appareil digestif' THEN 'Appareil digestif (2e année)'
  WHEN 'Appareil urinaire' THEN 'Appareil urinaire (2e année)'
  WHEN 'Appareil endocrinien' THEN 'Système endocrinien et reproduction (2e année)'
  WHEN 'Appareil nerveux' THEN 'Système nerveux et organes des sens (2e année)'
  WHEN 'Appareil cardio-vasculaire et psychologie médicale' THEN 'Cardio-respiratoire et sémiologie (3e année)'
  WHEN 'Appareil neurologique, locomoteur et cutané' THEN 'Neurologie, locomoteur et cutané (3e année)'
  WHEN 'Appareil endocrinien, de reproduction et urinaire' THEN 'Endocrinologie, uro-néphrologie et reproduction (3e année)'
  WHEN 'Appareil digestif et organes hématopoïétiques' THEN 'Digestif et hématopoïèse (3e année)'
  WHEN 'Appareil Locomoteur' THEN 'Appareil locomoteur'
  WHEN 'Chirurgie Générale' THEN 'Chirurgie générale'
  WHEN 'Gastro-Hépato-Entérologie' THEN 'Hépato-gastro-entérologie'
  WHEN 'Gynécologie-Obstétrique' THEN 'Gynécologie-obstétrique'
  WHEN 'Hémato-Oncologie' THEN 'Onco-hématologie'
  WHEN 'Maladies Infectieuses' THEN 'Maladies infectieuses'
  WHEN 'Maladies Systémiques' THEN 'Maladies systémiques'
  WHEN 'Médecine du Travail' THEN 'Médecine du travail'
  WHEN 'Médecine Légale' THEN 'Médecine légale'
  WHEN 'Parasitologie' THEN 'Parasitologie-mycologie'
  WHEN 'Psychiatrie / Santé Mentale' THEN 'Psychiatrie'
  WHEN 'UMC' THEN 'Urgences médico-chirurgicales'
  WHEN 'Uro-Néphrologie' THEN 'Uro-néphrologie'
  ELSE q."category"
END
FROM "units" u
JOIN "modules" m ON m."id" = u."module_id"
JOIN "years" y ON y."id" = m."year_id"
WHERE q."unit_id" = u."id"
  AND y."label" = 'Résidanat'
  AND q."category" IN (
    'Anatomie Pathologique', 'Appareil cardio-respiratoire', 'Appareil digestif',
    'Appareil urinaire', 'Appareil endocrinien', 'Appareil nerveux',
    'Appareil cardio-vasculaire et psychologie médicale',
    'Appareil neurologique, locomoteur et cutané',
    'Appareil endocrinien, de reproduction et urinaire',
    'Appareil digestif et organes hématopoïétiques',
    'Appareil Locomoteur', 'Chirurgie Générale', 'Gastro-Hépato-Entérologie',
    'Gynécologie-Obstétrique', 'Hémato-Oncologie', 'Maladies Infectieuses',
    'Maladies Systémiques', 'Médecine du Travail', 'Médecine Légale',
    'Parasitologie', 'Psychiatrie / Santé Mentale', 'UMC', 'Uro-Néphrologie'
  );

-- 5. Normalize the 16 stray Résidanat period='Clinique' rows to 'Médico-chirurgicale'.
UPDATE "questions" q
SET "period" = 'Médico-chirurgicale'
FROM "units" u
JOIN "modules" m ON m."id" = u."module_id"
JOIN "years" y ON y."id" = m."year_id"
WHERE q."unit_id" = u."id"
  AND y."label" = 'Résidanat'
  AND q."period" = 'Clinique';

-- 6. Normalize curly apostrophes and redundant whitespace on subcategory (cours).
UPDATE "questions"
SET "subcategory" = btrim(regexp_replace(replace("subcategory", E'\u2019', ''''), '\s+', ' ', 'g'))
WHERE "subcategory" IS NOT NULL
  AND ("subcategory" LIKE E'%\u2019%' OR "subcategory" ~ '\s{2,}' OR "subcategory" <> btrim("subcategory"));
