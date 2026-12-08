/**
 * Backfills Externat faculty prefixes onto `questions.sitting_label` for rows
 * currently lacking a faculty tag (`sitting_label IS NULL` or `'Externat YYYY'`),
 * using single-faculty session descriptors from the local archive.
 *
 * Strict attribution rule:
 *  - Only session folders whose `session.json` `Sources` line names a SINGLE
 *    Algerian faculty (with no "Autres facultés" / "Autres sources" / mixed pool)
 *    are eligible.
 *  - If the same neutral `external_id` (`hm_<12-hex>`) appears in 2+ different
 *    single-faculty sessions, it is treated as cross-faculty / national and left
 *    untagged so zero questions are misattributed.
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

/**
 * Parses `<p><strong><u>Sources :</u></strong> ...</p>` from `session.json`.
 * Returns a canonical faculty name ONLY if the session has no mixed/other pool
 * markers and matches exactly one Algerian faculty.
 */
function parseExclusiveSessionFaculty(sessionJsonPath: string): string | null {
  if (!fs.existsSync(sessionJsonPath)) return null;
  try {
    const sess = JSON.parse(fs.readFileSync(sessionJsonPath, "utf8")) as { description?: string };
    const desc = String(sess?.description || "");
    const m = desc.match(/Sources\s*:\s*<\/u><\/strong>\s*([^<]+)/i);
    if (!m) return null;
    const sourcesText = m[1].trim();
    // Reject mixed pools containing "autres", "militaire", "ecn", etc.
    if (/\b(autres?|militaire|ecn)\b/i.test(sourcesText)) return null;
    const matched = new Set<string>();
    for (const [re, canon] of CANONICAL_FACULTIES) {
      if (re.test(sourcesText)) matched.add(canon);
    }
    return matched.size === 1 ? [...matched][0] : null;
  } catch {
    return null;
  }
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

  // Map external_id -> Set of faculties across exclusive single-faculty sessions
  const facultiesByExtId = new Map<string, Set<string>>();
  const folderSummary: { folder: string; exclusiveFaculty: string | null; questions: number }[] = [];

  for (const entry of fs.readdirSync(archiveDir, { withFileTypes: true })) {
    if (!entry.isDirectory() || !entry.name.startsWith("out-")) continue;
    const folderPath = path.join(archiveDir, entry.name);
    const quizFile = fs.existsSync(path.join(folderPath, "quiz-all.json"))
      ? path.join(folderPath, "quiz-all.json")
      : fs.existsSync(path.join(folderPath, "quiz.json"))
        ? path.join(folderPath, "quiz.json")
        : null;
    if (!quizFile) continue;

    const exclusiveFac = parseExclusiveSessionFaculty(path.join(folderPath, "session.json"));
    const arr = JSON.parse(fs.readFileSync(quizFile, "utf8")) as {
      stem?: string;
      choices?: (string | { text?: string; label?: string })[];
    }[];
    folderSummary.push({ folder: entry.name, exclusiveFaculty: exclusiveFac, questions: arr.length });
    if (!exclusiveFac) continue;

    for (const q of arr) {
      const stem = String(q.stem || "").trim();
      if (!stem) continue;
      const choiceTexts = (q.choices || []).map((c) =>
        typeof c === "string" ? c : String(c.text || c.label || "")
      );
      const extId = makeHashId(stem, choiceTexts);
      let set = facultiesByExtId.get(extId);
      if (!set) {
        set = new Set<string>();
        facultiesByExtId.set(extId, set);
      }
      set.add(exclusiveFac);
    }
  }

  const unambiguousMap = new Map<string, string>();
  let multiFacultySharedCount = 0;
  for (const [extId, set] of facultiesByExtId.entries()) {
    if (set.size === 1) {
      unambiguousMap.set(extId, [...set][0]);
    } else {
      multiFacultySharedCount++;
    }
  }

  console.log("Session folders scanned:", JSON.stringify(folderSummary, null, 2));
  console.log(
    `Unique external_ids in single-faculty sessions: ${facultiesByExtId.size} | unambiguous single-faculty: ${unambiguousMap.size} | shared across 2+ faculties (left national): ${multiFacultySharedCount}`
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

    const updates: { id: string; newLabel: string; faculty: string; status: string; yearLabel: string }[] = [];
    for (const row of untaggedExternat) {
      const fac = unambiguousMap.get(row.external_id);
      if (!fac) continue;
      const newLabel = row.exam_year ? `${fac} ${row.exam_year}` : fac;
      updates.push({ id: row.id, newLabel, faculty: fac, status: row.status, yearLabel: row.year_label });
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
        .map((u) => `('${u.id}'::uuid, '${u.newLabel.replace(/'/g, "''")}')`)
        .join(",");
      await prisma.$executeRawUnsafe(`
        UPDATE questions AS q
        SET sitting_label = v.lbl
        FROM (VALUES ${valuesSql}) AS v(id, lbl)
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
