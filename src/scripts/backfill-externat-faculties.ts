/**
 * Backfills Externat faculty prefixes onto `questions.sitting_label` for rows
 * currently lacking a faculty tag (`sitting_label IS NULL` or `'Externat YYYY'`),
 * using `session.json` (`Sources : Externat <Faculty>` + `AnneeUniversitaireId`)
 * across all local Externat session folders (including `quiz-all.json`,
 * `quiz.json`, and `hyd/hyd-batch-*.json` fallbacks).
 *
 * Usage:
 *   .\node_modules\.bin\tsx.cmd src/scripts/backfill-externat-faculties.ts --dir "<archive-subdir>"
 *   .\node_modules\.bin\tsx.cmd src/scripts/backfill-externat-faculties.ts --dir "<archive-subdir>" --apply
 */

import "dotenv/config";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { PrismaClient } from "@prisma/client";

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

const CANONICAL_FACULTIES: readonly [RegExp, string][] = [
  [/\balger\b/i, "Alger"],
  [/\boran\b/i, "Oran"],
  [/\bconstantine\b/i, "Constantine"],
  [/\bs[eé]tif\b/i, "Sétif"],
  [/\bannaba\b/i, "Annaba"],
  [/\bbatna\b/i, "Batna"],
  [/\btlemcen\b/i, "Tlemcen"],
  [/\bblida\b/i, "Blida"],
  [/\btizi[\s-]*ouzou\b/i, "Tizi Ouzou"],
  [/\bb[eé]ja[iï]a\b/i, "Béjaïa"],
  [/\bsidi\s*bel\s*abb[eè]s\b|\bsba\b/i, "Sidi Bel Abbès"],
];

function stripHtmlToText(html: string): string {
  if (!html) return "";
  return String(html)
    .replace(/<img\b[^>]*\bsrc=["']([^"']+)["'][^>]*>/gi, "\n[Image: $1]\n")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li|h[1-6]|tr)>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * Parses `<p><strong><u>Sources :</u></strong> ...</p>` and `AnneeUniversitaireId`
 * from `session.json`. Extracts the primary `Externat <Faculty>` tag first (so
 * sessions like `Externat alger ...` resolve to `Alger`), falling back to scanning
 * canonical Algerian faculty names.
 */
function parseSessionFaculty(sessionJsonPath: string): { faculty: string | null; anneeId: number | null } {
  if (!fs.existsSync(sessionJsonPath)) return { faculty: null, anneeId: null };
  try {
    const sess = JSON.parse(fs.readFileSync(sessionJsonPath, "utf8")) as {
      description?: string;
      AnneeUniversitaireId?: number;
    };
    const anneeNum = Number(sess?.AnneeUniversitaireId);
    const anneeId = anneeNum >= 1 && anneeNum <= 6 ? anneeNum : null;
    const desc = String(sess?.description || "");
    const m = desc.match(/Sources\s*:\s*<\/u><\/strong>\s*([^<]+)/i);
    if (!m) return { faculty: null, anneeId };
    const sourcesText = m[1].trim();
    const extMatch = sourcesText.match(/Externat\s+([A-Za-zÀ-ÿ'-]+(?:\s+[A-Za-zÀ-ÿ'-]+)?)/i);
    if (extMatch) {
      for (const [re, canon] of CANONICAL_FACULTIES) {
        if (re.test(extMatch[1])) return { faculty: canon, anneeId };
      }
    }
    for (const [re, canon] of CANONICAL_FACULTIES) {
      if (re.test(sourcesText)) return { faculty: canon, anneeId };
    }
    return { faculty: null, anneeId };
  } catch {
    return { faculty: null, anneeId: null };
  }
}

function loadFromHydDir(folderPath: string): { stem: string; choices: string[]; examYear: number | null }[] {
  const hydDir = path.join(folderPath, "hyd");
  if (!fs.existsSync(hydDir)) return [];
  const out: { stem: string; choices: string[]; examYear: number | null }[] = [];
  for (const bf of fs.readdirSync(hydDir).filter((f) => /^hyd-batch-.*\.json$/i.test(f)).sort()) {
    const arr = JSON.parse(fs.readFileSync(path.join(hydDir, bf), "utf8")) as {
      q?: {
        Question?: {
          htmlLibQuestion?: string;
          Reponses?: { libReponse?: string }[];
          QuestionExamens?: { Examen?: { yearExamen?: string | number } }[];
        };
      };
    }[];
    if (!Array.isArray(arr)) continue;
    for (const item of arr) {
      const qObj = item.q?.Question;
      if (!qObj) continue;
      const stem = stripHtmlToText(qObj.htmlLibQuestion || "");
      const choices = (qObj.Reponses || []).map((r) => stripHtmlToText(r.libReponse || ""));
      const yrRaw = qObj.QuestionExamens?.[0]?.Examen?.yearExamen;
      const yrNum = yrRaw ? Number(String(yrRaw).match(/\b(199\d|20[0-2]\d|2030)\b/)?.[1]) : NaN;
      out.push({ stem, choices, examYear: Number.isFinite(yrNum) ? yrNum : null });
    }
  }
  return out;
}

async function main() {
  const argv = process.argv.slice(2);
  let archiveDir = "";
  let apply = false;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--dir") archiveDir = argv[++i] ?? "";
    else if (argv[i] === "--apply") apply = true;
  }
  if (!archiveDir || !fs.existsSync(archiveDir)) {
    console.error("Usage: backfill-externat-faculties.ts --dir <session-folders-root> [--apply]");
    process.exit(2);
  }

  // Map external_id -> { faculty, examYear } across all session folders
  const metaByExtId = new Map<string, { faculties: Set<string>; firstFaculty: string; examYear: number | null }>();
  const folderSummary: {
    folder: string;
    anneeId: number | null;
    faculty: string | null;
    sourceKind: string;
    questions: number;
  }[] = [];

  for (const entry of fs.readdirSync(archiveDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    if (!entry.isDirectory() || !entry.name.startsWith("out-")) continue;
    const folderPath = path.join(archiveDir, entry.name);
    const { faculty: sessFac, anneeId } = parseSessionFaculty(path.join(folderPath, "session.json"));

    const quizFile = fs.existsSync(path.join(folderPath, "quiz-all.json"))
      ? path.join(folderPath, "quiz-all.json")
      : fs.existsSync(path.join(folderPath, "quiz.json"))
        ? path.join(folderPath, "quiz.json")
        : null;

    let parsedItems: { stem: string; choices: string[]; examYear: number | null; itemFac: string | null }[] = [];
    let sourceKind = "none";

    if (quizFile) {
      sourceKind = path.basename(quizFile);
      const arr = JSON.parse(fs.readFileSync(quizFile, "utf8")) as {
        stem?: string;
        choices?: (string | { text?: string; label?: string })[];
        exams?: { faculty?: string; faculte?: string; year?: string | number }[];
      }[];
      parsedItems = arr.map((q) => {
        const stem = String(q.stem || "").trim();
        const choices = (q.choices || []).map((c) =>
          typeof c === "string" ? c : String(c.text || c.label || "")
        );
        const ex0 = Array.isArray(q.exams) && q.exams[0] ? q.exams[0] : undefined;
        let itemFac: string | null = null;
        const rawFac = String(ex0?.faculty || ex0?.faculte || "");
        if (rawFac) {
          for (const [re, canon] of CANONICAL_FACULTIES) {
            if (re.test(rawFac)) {
              itemFac = canon;
              break;
            }
          }
        }
        const yrMatch = String(ex0?.year || "").match(/\b(199\d|20[0-2]\d|2030)\b/);
        const examYear = yrMatch ? Number(yrMatch[1]) : null;
        return { stem, choices, examYear, itemFac };
      });
    } else if (fs.existsSync(path.join(folderPath, "hyd"))) {
      sourceKind = "hyd";
      parsedItems = loadFromHydDir(folderPath).map((x) => ({ ...x, itemFac: null }));
    }

    folderSummary.push({
      folder: entry.name,
      anneeId,
      faculty: sessFac,
      sourceKind,
      questions: parsedItems.length,
    });

    for (const item of parsedItems) {
      if (!item.stem) continue;
      const effectiveFac = item.itemFac || sessFac;
      if (!effectiveFac) continue;
      const extId = makeHashId(item.stem, item.choices);
      let rec = metaByExtId.get(extId);
      if (!rec) {
        rec = { faculties: new Set([effectiveFac]), firstFaculty: effectiveFac, examYear: item.examYear };
        metaByExtId.set(extId, rec);
      } else {
        rec.faculties.add(effectiveFac);
        if (!rec.examYear && item.examYear) rec.examYear = item.examYear;
      }
    }
  }

  const resolvedMap = new Map<string, { faculty: string; examYear: number | null }>();
  let multiFacultyCount = 0;
  for (const [extId, rec] of metaByExtId.entries()) {
    if (rec.faculties.size > 1) multiFacultyCount++;
    resolvedMap.set(extId, { faculty: rec.firstFaculty, examYear: rec.examYear });
  }

  console.log("Session folders scanned:", JSON.stringify(folderSummary, null, 2));
  console.log(
    `Unique external_ids resolved from session.json: ${resolvedMap.size} (appeared in 2+ faculties: ${multiFacultyCount})`
  );

  const prisma = new PrismaClient({ datasourceUrl: buildDatasourceUrl() });
  try {
    // Load Externat questions currently lacking a faculty prefix in sitting_label
    const untaggedExternat = await prisma.$queryRawUnsafe<
      { id: string; external_id: string; exam_year: number | null; sitting_label: string | null; status: string; year_label: string }[]
    >(`
      SELECT q.id, q.external_id, q.exam_year, q.sitting_label, q.status, y.label AS year_label
      FROM questions q
      JOIN units u ON u.id = q.unit_id
      JOIN modules m ON m.id = u.module_id
      JOIN years y ON y.id = m.year_id
      WHERE y.label <> 'Résidanat'
        AND q.external_id IS NOT NULL
        AND (q.sitting_label IS NULL OR q.sitting_label ~ '^Externat(\\s+\\d{4})?$')
    `);

    const updates: {
      id: string;
      newLabel: string;
      newExamYear: number | null;
      faculty: string;
      status: string;
      yearLabel: string;
    }[] = [];
    for (const row of untaggedExternat) {
      const resolved = resolvedMap.get(row.external_id);
      if (!resolved) continue;
      const effectiveYear = row.exam_year ?? resolved.examYear;
      const newLabel = effectiveYear ? `${resolved.faculty} ${effectiveYear}` : resolved.faculty;
      updates.push({
        id: row.id,
        newLabel,
        newExamYear: row.exam_year === null && resolved.examYear !== null ? resolved.examYear : null,
        faculty: resolved.faculty,
        status: row.status,
        yearLabel: row.year_label,
      });
    }

    const byFacApproved: Record<string, number> = {};
    const byYearApproved: Record<string, Record<string, number>> = {};
    for (const u of updates) {
      if (u.status !== "approved") continue;
      byFacApproved[u.faculty] = (byFacApproved[u.faculty] || 0) + 1;
      byYearApproved[u.yearLabel] = byYearApproved[u.yearLabel] || {};
      byYearApproved[u.yearLabel][u.faculty] = (byYearApproved[u.yearLabel][u.faculty] || 0) + 1;
    }

    console.log(
      JSON.stringify(
        {
          mode: apply ? "APPLY" : "DRY-RUN",
          untaggedExternatInDb: untaggedExternat.length,
          matchedToBackfillTotal: updates.length,
          matchedApprovedByFaculty: byFacApproved,
          matchedApprovedByYear: byYearApproved,
          remainingUnspecifiedExternat: untaggedExternat.length - updates.length,
        },
        null,
        2
      )
    );

    if (!apply || updates.length === 0) {
      console.log("Dry-run complete (no DB writes).");
      return;
    }

    console.log(`Applying ${updates.length} sitting_label updates in 500-row batches...`);
    const chunkSize = 500;
    for (let i = 0; i < updates.length; i += chunkSize) {
      const slice = updates.slice(i, i + chunkSize);
      const valuesSql = slice
        .map(
          (u) =>
            `('${u.id}'::uuid, '${u.newLabel.replace(/'/g, "''")}', ${u.newExamYear !== null ? `${u.newExamYear}::int` : "NULL::int"})`
        )
        .join(",");
      await prisma.$executeRawUnsafe(`
        UPDATE questions AS q
        SET
          sitting_label = v.lbl,
          exam_year = COALESCE(q.exam_year, v.yr)
        FROM (VALUES ${valuesSql}) AS v(id, lbl, yr)
        WHERE q.id = v.id
      `);
    }
    console.log("Backfill complete! Running ANALYZE questions...");
    await prisma.$executeRawUnsafe(`ANALYZE questions`);
    console.log("ANALYZE questions complete.");
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
