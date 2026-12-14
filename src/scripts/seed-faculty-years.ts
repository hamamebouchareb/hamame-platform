/**
 * Idempotent backfill script: ensures every live `fac-*` faculty has the full
 * Medicine year ladder (1ère année – 6ème année, Internat, Résidanat) with
 * `track = "medecine"` and canonical `orderIndex` (0..7).
 *
 * Does NOT touch, duplicate, or move any existing years, modules, units, or questions.
 *
 * Usage:
 *   npx tsx src/scripts/seed-faculty-years.ts
 */
import "dotenv/config";
import { PrismaClient } from "@prisma/client";
import { RESIDANAT_TRACK, RESIDANAT_YEAR_LABEL } from "../lib/residanat-taxonomy";

function buildDatasourceUrl(): string {
  const raw = process.env.DATABASE_URL ?? "";
  if (raw.includes(":5432") && raw.includes("pooler.supabase.com")) {
    const sep = raw.includes("?") ? "&" : "?";
    return raw.replace(":5432", ":6543") + (raw.includes("pgbouncer=true") ? "" : `${sep}pgbouncer=true`);
  }
  return raw;
}

const MEDICINE_YEAR_LADDER: readonly { label: string; orderIndex: number }[] = [
  { label: "1ère année", orderIndex: 0 },
  { label: "2ème année", orderIndex: 1 },
  { label: "3ème année", orderIndex: 2 },
  { label: "4ème année", orderIndex: 3 },
  { label: "5ème année", orderIndex: 4 },
  { label: "6ème année", orderIndex: 5 },
  { label: "Internat", orderIndex: 6 },
  { label: RESIDANAT_YEAR_LABEL, orderIndex: 7 },
];

const prisma = new PrismaClient({
  datasources: { db: { url: buildDatasourceUrl() } },
});

async function main() {
  const faculties = await prisma.faculty.findMany({
    where: {
      slug: { startsWith: "fac-" },
      rolloutStatus: { in: ["beta", "live"] },
    },
    orderBy: { slug: "asc" },
    select: { id: true, slug: true, name: true },
  });

  console.log(`Found ${faculties.length} selectable fac-* faculties.`);
  let createdTotal = 0;
  let skippedTotal = 0;

  for (const fac of faculties) {
    const existingYears = await prisma.year.findMany({
      where: { facultyId: fac.id, track: RESIDANAT_TRACK },
      select: { id: true, label: true, orderIndex: true },
    });
    const byLabel = new Map(existingYears.map((y) => [y.label, y]));

    let createdForFac = 0;
    for (const step of MEDICINE_YEAR_LADDER) {
      const existing = byLabel.get(step.label);
      if (existing) {
        skippedTotal += 1;
        continue;
      }
      await prisma.year.create({
        data: {
          facultyId: fac.id,
          label: step.label,
          track: RESIDANAT_TRACK,
          orderIndex: step.orderIndex,
        },
      });
      createdForFac += 1;
      createdTotal += 1;
    }
    console.log(`  ${fac.slug}: +${createdForFac} created (now ${existingYears.length + createdForFac} medecine years)`);
  }

  console.log(`Done. Created=${createdTotal}, alreadyPresent=${skippedTotal}.`);
}

main()
  .catch((err) => {
    console.error("seed-faculty-years failed:", err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
