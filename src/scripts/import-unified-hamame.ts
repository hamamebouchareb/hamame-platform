/**
 * Unified Hamame QCM Importer (hamame-questions.jsonl → Supabase PostgreSQL via Prisma).
 *
 * Usage:
 *   .\node_modules\.bin\tsx.cmd src/scripts/import-unified-hamame.ts --file "G:\My Drive\hamame-db\unified\hamame-questions.jsonl"
 *   .\node_modules\.bin\tsx.cmd src/scripts/import-unified-hamame.ts --file "G:\My Drive\hamame-db\unified\hamame-questions.jsonl" --apply --allow-production
 *
 * Behavior:
 *  - Default is --dry-run (reads DB + JSONL, computes backfill matches & new inserts, writes nothing).
 *  - Connects via Supabase transaction pooler (:5432 -> :6543 + &pgbouncer=true) with retry on P1001/P1017/P2024.
 *  - Step 1: Loads all existing `questions` + `question_options`, computes neutral `hm_<12-hex>` hashes matching
 *    `build-hamame-db.js`, and backfills `external_id` on matching existing rows (preserving all student attempts).
 *  - Step 2: Resolves/creates `Faculty -> Year -> Module -> Unit` sequentially (pooler-safe).
 *    - Externat -> `medicine` faculty, Years `"Year 1"`..`"Year 6"` + `"Externat Général"` (for Unknown studyYear).
 *    - Résidanat -> `fac-<slug>` from `RESIDANAT_FACULTIES` (or `medicine` when faculty is null), Year `"Résidanat"`.
 *  - Step 3: Streams net-new questions in 500-row chunks via `createMany({ skipDuplicates: true })`:
 *    - `hasAnswer === true`  -> `status = "approved"`
 *    - `hasAnswer === false` -> `status = "pending_review"`
 */

import "dotenv/config";
import crypto from "node:crypto";
import fs from "node:fs";
import { PrismaClient } from "@prisma/client";
import { canonicalEpreuve, RESIDANAT_FACULTIES, RESIDANAT_TRACK, RESIDANAT_YEAR_LABEL } from "../lib/residanat-taxonomy";
import { extractSittingFacultyFromLabel } from "../lib/pack-scope";

interface UnifiedChoice {
  key: string;
  text: string;
}

interface UnifiedRecord {
  id: string;
  examType: "Externat" | "Residanat";
  studyYear: number | "Residanat" | null;
  unit: string | null;
  module: string;
  cours: string;
  faculty: string | null;
  packFaculties?: string[];
  examYear: number | null;
  type: string;
  stem: string;
  choices: UnifiedChoice[];
  correct: string[];
  hasAnswer: boolean;
  modelAnswer?: string | null;
  explanation: { main?: string; choices?: Record<string, string> };
  hasExplanation: boolean;
  isParaphrased?: boolean;
  clinicalCase: { groupId?: string | null; story?: string | null } | null;
}

function mergeFacArrays(...lists: (readonly string[] | null | undefined)[]): string[] {
  const set = new Set<string>();
  for (const list of lists) {
    if (!Array.isArray(list)) continue;
    for (const item of list) {
      if (typeof item === "string" && item.trim()) set.add(item.trim());
    }
  }
  return [...set].sort();
}

interface Args {
  file: string;
  apply: boolean;
  allowProduction: boolean;
  chunkSize: number;
}

function parseArgs(argv: string[]): Args {
  const args: Args = {
    file: "G:\\My Drive\\hamame-db\\unified\\hamame-questions.jsonl",
    apply: false,
    allowProduction: false,
    chunkSize: 500,
  };
  for (let i = 0; i < argv.length; i++) {
    const f = argv[i];
    if (f === "--file") args.file = argv[++i] ?? args.file;
    else if (f === "--apply") args.apply = true;
    else if (f === "--allow-production") args.allowProduction = true;
    else if (f === "--chunk") args.chunkSize = Math.max(50, Number(argv[++i] ?? 500));
    else {
      console.error(`Unknown flag: ${f}`);
      process.exit(2);
    }
  }
  return args;
}

function buildDatasourceUrl(): string {
  const raw = process.env.DATABASE_URL ?? "";
  if (!raw) throw new Error("DATABASE_URL is not set");
  if (raw.includes(":6543")) {
    return raw.includes("pgbouncer=true") ? raw : `${raw}${raw.includes("?") ? "&" : "?"}pgbouncer=true`;
  }
  const swapped = raw.replace(":5432", ":6543");
  return swapped.includes("pgbouncer=true")
    ? swapped
    : `${swapped}${swapped.includes("?") ? "&" : "?"}pgbouncer=true`;
}

function dbGuard(url: string, apply: boolean, allowProduction: boolean): void {
  const parsed = new URL(url);
  console.log(`db: host=${parsed.hostname} port=${parsed.port} database=${parsed.pathname.replace(/^\//, "")}`);
  const local = parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1";
  if (apply && !local && !allowProduction) {
    console.error(`Refusing --apply on non-local host ${parsed.hostname} without --allow-production`);
    process.exit(2);
  }
}

function isTransient(err: unknown): boolean {
  const code = (err as { code?: string })?.code;
  if (code === "P1001" || code === "P1017" || code === "P2024") return true;
  const msg = String((err as Error)?.message ?? "");
  return /Can't reach database|server has closed|ECONNRESET|ENOTFOUND|EMAXCONNSESSION|connection|timeout/i.test(msg);
}

async function withRetry<T>(label: string, fn: () => Promise<T>): Promise<T> {
  let delay = 1000;
  for (let attempt = 1; attempt <= 8; attempt++) {
    try {
      return await fn();
    } catch (err) {
      if (!isTransient(err) || attempt === 8) throw err;
      console.error(`[retry ${attempt}/8] ${label}: ${(err as Error).message.slice(0, 120)} (wait ${delay}ms)`);
      await new Promise((r) => setTimeout(r, delay));
      delay = Math.min(delay * 2, 16000);
    }
  }
  throw new Error(`Unreachable: ${label}`);
}

function normKey(s: string): string {
  return String(s || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function makeHashId(stem: string, choiceTexts: string[]): string {
  const normChoices = choiceTexts.map((t) => normKey(t)).filter(Boolean).sort().join("|");
  const sig = normKey(stem) + "||" + normChoices;
  return "hm_" + crypto.createHash("sha1").update(sig).digest("hex").slice(0, 12);
}

function extractBodyText(bodyRichtext: unknown): string {
  if (typeof bodyRichtext === "string") return bodyRichtext;
  if (!bodyRichtext || typeof bodyRichtext !== "object") return "";
  const obj = bodyRichtext as { text?: unknown; blocks?: { text?: string }[] };
  if (typeof obj.text === "string") return obj.text;
  if (Array.isArray(obj.blocks)) {
    return obj.blocks.map((b) => (typeof b?.text === "string" ? b.text : "")).filter(Boolean).join("\n\n");
  }
  return "";
}

const RESIDANAT_SLUG_BY_WILAYA = new Map<string, string>(
  RESIDANAT_FACULTIES.map((f) => [normKey(f.wilaya), f.slug])
);

function resolveScope(rec: UnifiedRecord): {
  facultySlug: string;
  yearLabel: string;
  yearOrder: number;
  track: string;
  moduleName: string;
  unitName: string;
  category: string;
  subcategory: string | null;
  period: string | null;
  sittingLabel: string | null;
} {
  const moduleName = (rec.module || "Autre").trim().slice(0, 120);
  const cours = (rec.cours || "").trim().slice(0, 120);

  if (rec.examType === "Residanat" || rec.studyYear === "Residanat") {
    const facSlug = (rec.faculty && RESIDANAT_SLUG_BY_WILAYA.get(normKey(rec.faculty))) || "medicine";
    const period = canonicalEpreuve(rec.unit || "", moduleName, Boolean(rec.clinicalCase));
    const sittingLabel = rec.examYear ? `Résidanat ${rec.examYear}` : "Résidanat";
    return {
      facultySlug: facSlug,
      yearLabel: RESIDANAT_YEAR_LABEL,
      yearOrder: 7,
      track: RESIDANAT_TRACK,
      moduleName,
      unitName: cours || "Général",
      category: moduleName,
      subcategory: cours || null,
      period,
      sittingLabel,
    };
  }

  // Externat
  let yearLabel = "Externat Général";
  let yearOrder = 6;
  if (typeof rec.studyYear === "number" && rec.studyYear >= 1 && rec.studyYear <= 6) {
    yearLabel = `Year ${rec.studyYear}`;
    yearOrder = rec.studyYear - 1;
  }
  const unitName = cours || (rec.unit ? rec.unit.trim().slice(0, 120) : "") || "Général";
  const sittingLabel =
    rec.faculty && rec.examYear
      ? `${rec.faculty} ${rec.examYear}`
      : rec.faculty || (rec.examYear ? `Externat ${rec.examYear}` : null);

  return {
    facultySlug: "medicine",
    yearLabel,
    yearOrder,
    track: "medecine",
    moduleName,
    unitName,
    category: moduleName,
    subcategory: cours || null,
    period: rec.unit ? rec.unit.trim().slice(0, 120) : null,
    sittingLabel,
  };
}

function formatExplanation(rec: UnifiedRecord): string {
  const parts: string[] = [];
  const main = (rec.explanation?.main || "").trim();
  if (main) parts.push(main);
  const choiceExpl = rec.explanation?.choices || {};
  const letters = Object.keys(choiceExpl).sort();
  if (letters.length > 0) {
    parts.push(letters.map((l) => `${l} — ${String(choiceExpl[l]).trim()}`).join("\n"));
  }
  const joined = parts.join("\n\n").trim();
  if (joined) return joined;
  if (rec.hasAnswer && rec.correct.length > 0) {
    return `Réponse${rec.correct.length > 1 ? "s" : ""} : ${rec.correct.join(", ")}.`;
  }
  return "En attente de correction.";
}

function hasRealExplanationText(rec: UnifiedRecord): boolean {
  const main = (rec.explanation?.main || "").trim();
  if (main && !/^en attente de correction\.?$/i.test(main)) return true;
  const choiceExpl = rec.explanation?.choices || {};
  return Object.values(choiceExpl).some((v) => String(v || "").trim().length > 0);
}

function resolveImportStatus(rec: UnifiedRecord, qType: string): "approved" | "pending_review" {
  if (qType === "QROC") {
    const cleanModelAnswer = (rec.modelAnswer || "").trim();
    return cleanModelAnswer || hasRealExplanationText(rec) ? "approved" : "pending_review";
  }
  return rec.hasAnswer ? "approved" : "pending_review";
}

function mapQuestionType(rec: UnifiedRecord): string {
  const t = String(rec.type || "").toUpperCase();
  if (t === "QROC" || rec.choices.length === 0) return "QROC";
  if (t === "QCS" && rec.correct.length <= 1) return "QCS";
  return "QCM"; // QCM + COMBINAISON + multi-answer QCS
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const url = buildDatasourceUrl();
  dbGuard(url, args.apply, args.allowProduction);

  console.log(`Mode: ${args.apply ? "APPLY (LIVE WRITES)" : "DRY-RUN (READ ONLY)"}`);
  console.log(`Reading ${args.file}...`);
  const raw = fs.readFileSync(args.file, "utf8");
  const lines = raw.split("\n").filter((l) => l.length > 0);
  const records: UnifiedRecord[] = lines.map((l) => JSON.parse(l) as UnifiedRecord);
  const recordById = new Map<string, UnifiedRecord>();
  for (const r of records) recordById.set(r.id, r);
  const jsonlIds = new Set(recordById.keys());
  console.log(`Loaded ${records.length} unified records (${jsonlIds.size} unique external_ids).`);

  const prisma = new PrismaClient({ datasourceUrl: url });
  try {
    // --- STEP 1: Load existing questions & match for external_id + pack_faculties backfill ---
    // IMPORTANT: Never SELECT pack_faculties here so dry-run works safely BEFORE the migration is deployed.
    console.log("Loading existing DB questions for external_id & packFaculties check...");
    const existingExternalIds = new Set<string>();
    const backfillPairs: { id: string; externalId: string }[] = [];
    const packFacultiesUpdates: { id: string; packFaculties: string[] }[] = [];
    let existingCount = 0;
    let alreadyTagged = 0;
    let cursor: string | undefined = undefined;
    const pageSize = 2000;

    while (true) {
      const batch: {
        id: string;
        externalId: string | null;
        sittingLabel: string | null;
        bodyRichtext: unknown;
        options: { bodyText: string }[];
      }[] = await withRetry("load-existing", () =>
        prisma.question.findMany({
          take: pageSize,
          ...(cursor ? { skip: 1, cursor: { id: cursor } } : {}),
          orderBy: { id: "asc" },
          select: {
            id: true,
            externalId: true,
            sittingLabel: true,
            bodyRichtext: true,
            options: { select: { bodyText: true } },
          },
        })
      );
      if (batch.length === 0) break;
      existingCount += batch.length;
      cursor = batch[batch.length - 1].id;

      for (const row of batch) {
        let matchedExtId: string | null = null;
        if (row.externalId) {
          alreadyTagged++;
          existingExternalIds.add(row.externalId);
          matchedExtId = row.externalId;
        } else {
          const fullText = extractBodyText(row.bodyRichtext);
          const optTexts = row.options.map((o) => o.bodyText);
          const h1 = makeHashId(fullText, optTexts);
          if (jsonlIds.has(h1) && !existingExternalIds.has(h1)) {
            matchedExtId = h1;
          } else {
            const splitIdx = fullText.lastIndexOf("\n\n");
            if (splitIdx !== -1) {
              const h2 = makeHashId(fullText.slice(splitIdx + 2), optTexts);
              if (jsonlIds.has(h2) && !existingExternalIds.has(h2)) {
                matchedExtId = h2;
              }
            }
          }
          if (matchedExtId) {
            existingExternalIds.add(matchedExtId);
            backfillPairs.push({ id: row.id, externalId: matchedExtId });
          }
        }

        if (matchedExtId) {
          const rec = recordById.get(matchedExtId);
          const existingSittingFac = extractSittingFacultyFromLabel(row.sittingLabel);
          const desiredFacs = mergeFacArrays(
            rec?.packFaculties,
            rec?.faculty ? [rec.faculty] : [],
            existingSittingFac ? [existingSittingFac] : []
          );
          if (desiredFacs.length > 0) {
            packFacultiesUpdates.push({ id: row.id, packFaculties: desiredFacs });
          }
        }
      }
    }

    console.log(
      `Existing DB questions: ${existingCount} | already tagged: ${alreadyTagged} | backfill matches: ${backfillPairs.length} | packFaculties updates: ${packFacultiesUpdates.length}`
    );

    // Compute net-new records
    const toInsert = records.filter((r) => !existingExternalIds.has(r.id));
    const newApproved = toInsert.filter((r) => resolveImportStatus(r, mapQuestionType(r)) === "approved").length;
    const newPending = toInsert.length - newApproved;
    const totalOptionsToInsert = toInsert.reduce(
      (acc, r) => acc + (mapQuestionType(r) === "QROC" ? 0 : r.choices.length),
      0
    );

    // Compute unique curriculum tree needed for toInsert
    const faculties = await withRetry("load-faculties", () =>
      prisma.faculty.findMany({ select: { id: true, slug: true } })
    );
    const facultyBySlug = new Map(faculties.map((f) => [f.slug, f.id]));

    const years = await withRetry("load-years", () =>
      prisma.year.findMany({ select: { id: true, facultyId: true, label: true, track: true } })
    );
    const yearKey = (facId: string, label: string, track: string) => `${facId}||${label}||${track}`;
    const yearByKey = new Map(years.map((y) => [yearKey(y.facultyId, y.label, y.track ?? ""), y.id]));

    const modules = await withRetry("load-modules", () =>
      prisma.module.findMany({ select: { id: true, yearId: true, name: true } })
    );
    const modKey = (yId: string, name: string) => `${yId}||${name}`;
    const moduleByKey = new Map(modules.map((m) => [modKey(m.yearId, m.name), m.id]));

    const units = await withRetry("load-units", () =>
      prisma.unit.findMany({ select: { id: true, moduleId: true, name: true } })
    );
    const uKey = (mId: string, name: string) => `${mId}||${name}`;
    const unitByKey = new Map(units.map((u) => [uKey(u.moduleId, u.name), u.id]));

    const neededFaculties = new Map<string, { slug: string; name: string }>();
    const neededYears = new Map<string, { facSlug: string; label: string; track: string; orderIndex: number }>();
    const neededModules = new Map<string, { yk: string; name: string }>();
    const neededUnits = new Map<string, { mk: string; name: string }>();
    const yearDistribution: Record<string, number> = {};
    const facultyDistribution: Record<string, number> = {};

    const residanatMetaBySlug = new Map(RESIDANAT_FACULTIES.map((f) => [f.slug, f]));

    // Ensure fac-bejaia is tracked if missing in DB so --apply upserts it even for Externat-only Bejaia packs
    const bejaiaDef = residanatMetaBySlug.get("fac-bejaia");
    if (bejaiaDef && !facultyBySlug.has("fac-bejaia")) {
      neededFaculties.set("fac-bejaia", { slug: bejaiaDef.slug, name: bejaiaDef.name });
    }

    for (const r of toInsert) {
      const s = resolveScope(r);
      yearDistribution[s.yearLabel] = (yearDistribution[s.yearLabel] || 0) + 1;
      for (const pf of mergeFacArrays(r.packFaculties, r.faculty ? [r.faculty] : [])) {
        facultyDistribution[pf] = (facultyDistribution[pf] || 0) + 1;
      }
      let facId = facultyBySlug.get(s.facultySlug);
      if (!facId) {
        const def = residanatMetaBySlug.get(s.facultySlug);
        if (!def) throw new Error(`Missing faculty slug in DB and RESIDANAT_FACULTIES: ${s.facultySlug}`);
        neededFaculties.set(s.facultySlug, { slug: def.slug, name: def.name });
        facId = `NEW:${s.facultySlug}`;
      }
      const yk = yearKey(facId, s.yearLabel, s.track);
      if (!yearByKey.has(yk) && !neededYears.has(yk)) {
        neededYears.set(yk, { facSlug: s.facultySlug, label: s.yearLabel, track: s.track, orderIndex: s.yearOrder });
      }
      const mk = `${yk}@@${s.moduleName}`;
      if (!neededModules.has(mk)) neededModules.set(mk, { yk, name: s.moduleName });
      const uk = `${mk}@@${s.unitName}`;
      if (!neededUnits.has(uk)) neededUnits.set(uk, { mk, name: s.unitName });
    }

    console.log(
      JSON.stringify(
        {
          summary: {
            jsonlTotal: records.length,
            existingDbQuestions: existingCount,
            alreadyTaggedWithExternalId: alreadyTagged,
            backfillMatchesToTag: backfillPairs.length,
            existingPackFacultiesToUpdate: packFacultiesUpdates.length,
            netNewQuestionsToInsert: toInsert.length,
            netNewApproved: newApproved,
            netNewPendingReview: newPending,
            netNewOptionsToInsert: totalOptionsToInsert,
            newFacultiesToCreate: [...neededFaculties.keys()],
            newYearsToCreate: neededYears.size,
            distinctModuleScopesInNew: neededModules.size,
            distinctUnitScopesInNew: neededUnits.size,
            netNewByYearLabel: yearDistribution,
            netNewPackFacultyCounts: facultyDistribution,
          },
        },
        null,
        2
      )
    );

    if (!args.apply) {
      console.log("DRY-RUN complete. No writes performed.");
      return;
    }

    // --- APPLY STEP 0: Upsert missing faculties (e.g. fac-bejaia) ---
    for (const def of neededFaculties.values()) {
      const upserted = await withRetry(`upsert-faculty-${def.slug}`, () =>
        prisma.faculty.upsert({
          where: { slug: def.slug },
          update: {},
          create: { slug: def.slug, name: def.name, rolloutStatus: "live" },
          select: { id: true },
        })
      );
      facultyBySlug.set(def.slug, upserted.id);
    }

    // --- APPLY STEP 1: Backfill external_id on matching existing rows ---
    if (backfillPairs.length > 0) {
      console.log(`Backfilling external_id on ${backfillPairs.length} existing questions...`);
      const bfChunk = 500;
      for (let i = 0; i < backfillPairs.length; i += bfChunk) {
        const slice = backfillPairs.slice(i, i + bfChunk);
        const valuesSql = slice
          .map((p) => `('${p.id}'::uuid, '${p.externalId.replace(/'/g, "''")}')`)
          .join(",");
        await withRetry(`backfill-${i}`, () =>
          prisma.$executeRawUnsafe(
            `UPDATE questions AS q SET external_id = v.ext_id
             FROM (VALUES ${valuesSql}) AS v(id, ext_id)
             WHERE q.id = v.id AND q.external_id IS NULL`
          )
        );
      }
      console.log("Backfill complete.");
    }

    // --- APPLY STEP 1b: Union pack_faculties onto existing matched questions ---
    if (packFacultiesUpdates.length > 0) {
      console.log(`Updating pack_faculties on ${packFacultiesUpdates.length} existing questions...`);
      const pfChunk = 500;
      for (let i = 0; i < packFacultiesUpdates.length; i += pfChunk) {
        const slice = packFacultiesUpdates.slice(i, i + pfChunk);
        const valuesSql = slice
          .map((p) => {
            const arrSql = `ARRAY[${p.packFaculties.map((f) => `'${f.replace(/'/g, "''")}'`).join(",")}]::text[]`;
            return `('${p.id}'::uuid, ${arrSql})`;
          })
          .join(",");
        await withRetry(`pack-faculties-${i}`, () =>
          prisma.$executeRawUnsafe(
            `UPDATE questions AS q
             SET pack_faculties = ARRAY(SELECT DISTINCT f FROM unnest(q.pack_faculties || v.facs) AS f ORDER BY f)
             FROM (VALUES ${valuesSql}) AS v(id, facs)
             WHERE q.id = v.id`
          )
        );
      }
      console.log("pack_faculties update complete.");
    }

    // --- APPLY STEP 2: Create missing Years, Modules, Units ---
    let createdYears = 0;
    const remappedYearKeys = new Map<string, string>();
    for (const [yk, info] of neededYears.entries()) {
      const facId = facultyBySlug.get(info.facSlug)!;
      const realYk = yearKey(facId, info.label, info.track);
      const existingId = yearByKey.get(realYk);
      if (existingId) {
        remappedYearKeys.set(yk, existingId);
        continue;
      }
      const created = await withRetry(`create-year-${info.label}`, () =>
        prisma.year.create({
          data: { facultyId: facId, label: info.label, track: info.track, orderIndex: info.orderIndex },
          select: { id: true },
        })
      );
      yearByKey.set(realYk, created.id);
      remappedYearKeys.set(yk, created.id);
      createdYears++;
    }
    console.log(`Created ${createdYears} missing Year(s).`);

    // Create missing Modules in bulk per year
    const missingModulesData: { yearId: string; name: string; orderIndex: number }[] = [];
    const modOrderByYear = new Map<string, number>();
    for (const { yk, name } of neededModules.values()) {
      const yId = remappedYearKeys.get(yk) ?? yearByKey.get(yk)!;
      if (!moduleByKey.has(modKey(yId, name))) {
        const nextIdx = modOrderByYear.get(yId) ?? 0;
        modOrderByYear.set(yId, nextIdx + 1);
        missingModulesData.push({ yearId: yId, name, orderIndex: nextIdx });
      }
    }
    if (missingModulesData.length > 0) {
      for (let i = 0; i < missingModulesData.length; i += 500) {
        await withRetry(`create-modules-${i}`, () =>
          prisma.module.createMany({ data: missingModulesData.slice(i, i + 500) })
        );
      }
      const allMods = await withRetry("reload-modules", () =>
        prisma.module.findMany({ select: { id: true, yearId: true, name: true } })
      );
      moduleByKey.clear();
      for (const m of allMods) moduleByKey.set(modKey(m.yearId, m.name), m.id);
    }
    console.log(`Created ${missingModulesData.length} missing Module(s).`);

    // Create missing Units in bulk
    const missingUnitsData: { moduleId: string; name: string; orderIndex: number }[] = [];
    const unitOrderByMod = new Map<string, number>();
    for (const { mk, name } of neededUnits.values()) {
      const [yk, modName] = mk.split("@@");
      const yId = remappedYearKeys.get(yk) ?? yearByKey.get(yk)!;
      const mId = moduleByKey.get(modKey(yId, modName))!;
      if (!unitByKey.has(uKey(mId, name))) {
        const nextIdx = unitOrderByMod.get(mId) ?? 0;
        unitOrderByMod.set(mId, nextIdx + 1);
        missingUnitsData.push({ moduleId: mId, name, orderIndex: nextIdx });
      }
    }
    if (missingUnitsData.length > 0) {
      for (let i = 0; i < missingUnitsData.length; i += 500) {
        await withRetry(`create-units-${i}`, () =>
          prisma.unit.createMany({ data: missingUnitsData.slice(i, i + 500) })
        );
      }
      const allUnits = await withRetry("reload-units", () =>
        prisma.unit.findMany({ select: { id: true, moduleId: true, name: true } })
      );
      unitByKey.clear();
      for (const u of allUnits) unitByKey.set(uKey(u.moduleId, u.name), u.id);
    }
    console.log(`Created ${missingUnitsData.length} missing Unit(s).`);

    // --- APPLY STEP 3: Chunked insert of Questions + QuestionOptions ---
    console.log(`Inserting ${toInsert.length} questions in chunks of ${args.chunkSize}...`);
    let insertedQuestions = 0;
    let insertedOptions = 0;

    for (let i = 0; i < toInsert.length; i += args.chunkSize) {
      const slice = toInsert.slice(i, i + args.chunkSize);
      const qRows: {
        id: string;
        externalId: string;
        clinicalCaseGroupId: string | null;
        unitId: string;
        type: string;
        source: string;
        examYear: number | null;
        sittingLabel: string | null;
        packFaculties: string[];
        category: string | null;
        subcategory: string | null;
        period: string | null;
        status: string;
        bodyRichtext: { text: string };
        explanationRichtext: { text: string };
        modelAnswer: string | null;
        universityId: null;
      }[] = [];

      const optRowsByQid = new Map<
        string,
        { id: string; questionId: string; bodyText: string; isCorrect: boolean; orderIndex: number }[]
      >();

      for (const r of slice) {
        const s = resolveScope(r);
        const facId = facultyBySlug.get(s.facultySlug)!;
        const yId = yearByKey.get(yearKey(facId, s.yearLabel, s.track))!;
        const mId = moduleByKey.get(modKey(yId, s.moduleName))!;
        const uId = unitByKey.get(uKey(mId, s.unitName))!;
        const qId = crypto.randomUUID();
        const qType = mapQuestionType(r);
        const bodyText = r.clinicalCase?.story ? `${r.clinicalCase.story}\n\n${r.stem}` : r.stem;
        const cleanModelAnswer =
          qType === "QROC" && typeof r.modelAnswer === "string" && r.modelAnswer.trim()
            ? r.modelAnswer.trim()
            : null;
        const status = resolveImportStatus(r, qType);

        qRows.push({
          id: qId,
          externalId: r.id,
          clinicalCaseGroupId: r.clinicalCase?.groupId ?? null,
          unitId: uId,
          type: qType,
          source: "official_exam",
          examYear: r.examYear,
          sittingLabel: s.sittingLabel,
          packFaculties: mergeFacArrays(r.packFaculties, r.faculty ? [r.faculty] : []),
          category: s.category,
          subcategory: s.subcategory,
          period: s.period,
          status,
          bodyRichtext: { text: bodyText },
          explanationRichtext: { text: formatExplanation(r) },
          modelAnswer: cleanModelAnswer,
          universityId: null,
        });

        if (qType !== "QROC" && r.choices.length > 0) {
          const correctSet = new Set(r.correct.map((c) => c.toUpperCase()));
          optRowsByQid.set(
            qId,
            r.choices.map((c, idx) => ({
              id: crypto.randomUUID(),
              questionId: qId,
              bodyText: c.text || "(vide)",
              isCorrect: correctSet.has(c.key.toUpperCase()),
              orderIndex: idx,
            }))
          );
        }
      }

      const qRes = await withRetry(`insert-q-${i}`, () =>
        prisma.question.createMany({ data: qRows, skipDuplicates: true })
      );
      insertedQuestions += qRes.count;

      let optsToWrite: { id: string; questionId: string; bodyText: string; isCorrect: boolean; orderIndex: number }[];
      if (qRes.count === qRows.length) {
        optsToWrite = [...optRowsByQid.values()].flat();
      } else {
        // Retry-safe: only insert options for questions that were actually inserted with our UUID
        const insertedIds = await withRetry(`verify-q-${i}`, () =>
          prisma.question.findMany({
            where: { id: { in: qRows.map((q) => q.id) } },
            select: { id: true },
          })
        );
        const validSet = new Set(insertedIds.map((x) => x.id));
        optsToWrite = [];
        for (const [qid, opts] of optRowsByQid.entries()) {
          if (validSet.has(qid)) optsToWrite.push(...opts);
        }
      }

      if (optsToWrite.length > 0) {
        const oRes = await withRetry(`insert-opt-${i}`, () =>
          prisma.questionOption.createMany({ data: optsToWrite, skipDuplicates: true })
        );
        insertedOptions += oRes.count;
      }

      if ((i / args.chunkSize) % 20 === 0 || i + args.chunkSize >= toInsert.length) {
        console.log(
          `Progress: ${Math.min(i + args.chunkSize, toInsert.length)}/${toInsert.length} processed | inserted Q=${insertedQuestions}, opts=${insertedOptions}`
        );
      }
    }

    // Final DB stats
    const finalDbSize = await prisma.$queryRawUnsafe<{ size_pretty: string }[]>(
      `SELECT pg_size_pretty(pg_database_size(current_database())) AS size_pretty`
    );
    const finalCounts = await prisma.question.groupBy({ by: ["status"], _count: { _all: true } });
    const finalOptCount = await prisma.questionOption.count();
    console.log("\n=== IMPORT COMPLETE ===");
    console.log(
      JSON.stringify(
        {
          backfilledExisting: backfillPairs.length,
          insertedQuestions,
          insertedOptions,
          finalQuestionsByStatus: finalCounts,
          finalOptionCount: finalOptCount,
          finalDbSize: finalDbSize[0]?.size_pretty,
        },
        null,
        2
      )
    );
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
