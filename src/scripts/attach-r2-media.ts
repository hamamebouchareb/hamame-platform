/**
 * Attach mirrored Cloudflare R2 images (`https://media.hamame.app/qcm/<sha1>.<ext>`)
 * from `G:\My Drive\hamame-db\media-manifest.json` onto existing Supabase `Question`
 * rows matched by `external_id` (`hm_<12-hex>` matching `build-hamame-db.js`).
 *
 * Usage:
 *   node .\node_modules\tsx\dist\cli.mjs src/scripts/attach-r2-media.ts --dry-run
 *   node .\node_modules\tsx\dist\cli.mjs src/scripts/attach-r2-media.ts --apply --allow-production
 *
 * Safety:
 * - Default mode is 100% read-only (`--dry-run`).
 * - Writes require BOTH `--apply` AND `--allow-production`.
 * - Sequential Prisma queries only (never wraps Prisma calls in Promise.all).
 * - Idempotent: checks both `doc.images` and `[Image: ...]` tokens in `doc.text`/`doc.blocks`
 *   so duplicate URLs are never appended.
 */

import "dotenv/config";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { Prisma, PrismaClient } from "@prisma/client";

const HAMAME_DB_ROOT = "G:\\My Drive\\hamame-db";
const MBSET_ROOT = path.join(HAMAME_DB_ROOT, "MBset");
const MANIFEST_PATH = path.join(HAMAME_DB_ROOT, "media-manifest.json");
const DB_BATCH_SIZE = 500;

const PACK_ROOTS: Array<[string, string]> = [
  ["out-constantine", "Constantine"],
  ["out-bejaia", "Béjaïa"],
  ["out-setif", "Sétif"],
  ["out-fac", "Alger"],
];

const FORBIDDEN_RE = /\b(majorqcm|medspacedz|medspace|medspark|mbset|hb-db)\b/gi;
const IMG_TAG_RE = /<img\b[^>]*\bsrc=["']([^"']+)["'][^>]*>/gi;
const URL_RE = /https?:\/\/[^\s"'<>\\)\]]+/gi;

interface MediaManifest {
  updatedAt?: string;
  publicBaseUrl?: string;
  stats?: Record<string, number>;
  bySourceUrl: Record<string, string>;
  failed: Record<string, string>;
}

interface QuestionMediaPlan {
  externalId: string;
  stemUrls: Set<string>;
  explUrls: Set<string>;
  projectedStemUrls: Set<string>;
  projectedExplUrls: Set<string>;
}

// --- Exact build-hamame-db.js hash helpers ---

function scrub(s: unknown): string {
  if (s == null) return "";
  return String(s)
    .replace(/[\u2028\u2029]/g, " ")
    .replace(FORBIDDEN_RE, "")
    .replace(/[ \t]{2,}/g, " ")
    .trim();
}

function normKey(s: unknown): string {
  return String(s || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function makeHashId(stem: string, choices: Array<{ text: string }>): string {
  const normChoices = (choices || [])
    .map((c) => normKey(c.text || ""))
    .filter(Boolean)
    .sort()
    .join("|");
  const sig = normKey(stem) + "||" + normChoices;
  const h = createHash("sha1").update(sig).digest("hex").slice(0, 12);
  return "hm_" + h;
}

function normalizeCandidateUrl(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("//")) return `https:${trimmed}`;
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  return null;
}

// --- Pooler-safe Prisma URL ---

function buildDatasourceUrl(): string | undefined {
  const raw = process.env.DATABASE_URL;
  if (!raw) return undefined;
  if (raw.includes("pgbouncer")) return raw;
  const replaced = raw.replace(/(:5432)/, ":6543");
  return replaced.includes("?") ? `${replaced}&pgbouncer=true` : `${replaced}?pgbouncer=true`;
}

// --- Richtext inspection & idempotent attachment ---

function extractExistingUrls(doc: Prisma.JsonValue): Set<string> {
  const urls = new Set<string>();
  if (!doc || typeof doc !== "object" || Array.isArray(doc)) return urls;
  const obj = doc as Record<string, unknown>;

  if (Array.isArray(obj.images)) {
    for (const u of obj.images) {
      if (typeof u === "string" && u.trim()) urls.add(u.trim());
    }
  }
  if (typeof obj.text === "string" && (obj.text.includes("http://") || obj.text.includes("https://"))) {
    for (const m of obj.text.match(URL_RE) || []) {
      urls.add(m.replace(/&quot;.*$/i, "").replace(/[.,;]+$/, ""));
    }
  }
  if (Array.isArray(obj.blocks)) {
    for (const b of obj.blocks) {
      if (!b || typeof b !== "object") continue;
      const rec = b as Record<string, unknown>;
      if (typeof rec.url === "string" && rec.url.trim()) urls.add(rec.url.trim());
      if (typeof rec.src === "string" && rec.src.trim()) urls.add(rec.src.trim());
      if (typeof rec.text === "string" && (rec.text.includes("http://") || rec.text.includes("https://"))) {
        for (const m of rec.text.match(URL_RE) || []) {
          urls.add(m.replace(/&quot;.*$/i, "").replace(/[.,;]+$/, ""));
        }
      }
    }
  }
  return urls;
}

function appendMissingImages(
  doc: Prisma.JsonValue,
  candidateR2Urls: Set<string>
): { nextDoc: Prisma.InputJsonValue; addedCount: number } | null {
  if (candidateR2Urls.size === 0) return null;
  const existingAll = extractExistingUrls(doc);
  const toAdd: string[] = [];
  for (const url of candidateR2Urls) {
    if (!existingAll.has(url)) {
      toAdd.push(url);
      existingAll.add(url);
    }
  }
  if (toAdd.length === 0) return null;

  const baseObj: Record<string, unknown> =
    doc && typeof doc === "object" && !Array.isArray(doc) ? { ...(doc as Record<string, unknown>) } : {};
  const existingImages = Array.isArray(baseObj.images)
    ? baseObj.images.filter((x): x is string => typeof x === "string")
    : [];
  const nextImages = [...existingImages, ...toAdd];
  return {
    nextDoc: { ...baseObj, images: nextImages } as Prisma.InputJsonValue,
    addedCount: toAdd.length,
  };
}

// --- Load manifest & scan 58 hydrated MBset folders ---

function loadManifest(): MediaManifest {
  if (!fs.existsSync(MANIFEST_PATH)) {
    throw new Error(
      `Manifest not found at ${MANIFEST_PATH}. Run mirror-mbset-media-to-r2.mjs --apply first.`
    );
  }
  const parsed = JSON.parse(fs.readFileSync(MANIFEST_PATH, "utf8")) as Partial<MediaManifest>;
  return {
    updatedAt: parsed.updatedAt,
    publicBaseUrl: parsed.publicBaseUrl,
    stats: parsed.stats,
    bySourceUrl: parsed.bySourceUrl && typeof parsed.bySourceUrl === "object" ? parsed.bySourceUrl : {},
    failed: parsed.failed && typeof parsed.failed === "object" ? parsed.failed : {},
  };
}

function collectMbsetQuestionMedia(manifest: MediaManifest): {
  plansByExternalId: Map<string, QuestionMediaPlan>;
  foldersScanned: number;
  questionsScanned: number;
  questionsWithSourceImages: number;
  unresolvedSourceRefs: number;
} {
  const plansByExternalId = new Map<string, QuestionMediaPlan>();
  let foldersScanned = 0;
  let questionsScanned = 0;
  let questionsWithSourceImages = 0;
  let unresolvedSourceRefs = 0;

  for (const [subDir] of PACK_ROOTS) {
    const facRoot = path.join(MBSET_ROOT, subDir);
    if (!fs.existsSync(facRoot)) continue;
    const hydDirs = fs
      .readdirSync(facRoot, { withFileTypes: true })
      .filter((e) => {
        if (!e.isDirectory() || !e.name.endsWith("-hydrated")) return false;
        if (subDir === "out-fac" && !e.name.endsWith("-alger-hydrated")) return false;
        return true;
      })
      .map((e) => e.name)
      .sort();

    for (const hd of hydDirs) {
      const hydPath = path.join(facRoot, hd);
      const batchFiles = fs
        .readdirSync(hydPath)
        .filter((f) => /^hyd-batch-.*\.json$/i.test(f))
        .sort();
      if (batchFiles.length === 0) continue;
      foldersScanned++;

      for (const bf of batchFiles) {
        let rawBatch: unknown;
        try {
          rawBatch = JSON.parse(fs.readFileSync(path.join(hydPath, bf), "utf8"));
        } catch {
          continue;
        }
        const qs = Array.isArray(rawBatch)
          ? rawBatch
          : ((rawBatch as { questions?: unknown[]; data?: unknown[] })?.questions ??
            (rawBatch as { data?: unknown[] })?.data ??
            []);
        if (!Array.isArray(qs)) continue;

        for (const q of qs as Array<Record<string, unknown>>) {
          questionsScanned++;
          const rawStemUrls: string[] = [];
          const rawExplUrls: string[] = [];

          if (Array.isArray(q.imageUrls)) {
            for (const u of q.imageUrls) {
              const norm = normalizeCandidateUrl(u);
              if (norm) rawStemUrls.push(norm);
            }
          }
          if (Array.isArray(q.explanationImageUrls)) {
            for (const u of q.explanationImageUrls) {
              const norm = normalizeCandidateUrl(u);
              if (norm) rawExplUrls.push(norm);
            }
          }

          for (const [field, target] of [
            ["text", rawStemUrls],
            ["casContent", rawStemUrls],
            ["explanation", rawExplUrls],
          ] as const) {
            const val = q[field];
            if (typeof val !== "string" || !val.includes("<img")) continue;
            IMG_TAG_RE.lastIndex = 0;
            let m: RegExpExecArray | null;
            while ((m = IMG_TAG_RE.exec(val)) !== null) {
              const norm = normalizeCandidateUrl(m[1]);
              if (norm) target.push(norm);
            }
          }

          if (rawStemUrls.length === 0 && rawExplUrls.length === 0) continue;
          questionsWithSourceImages++;

          const suggestions = Array.isArray(q.suggestions)
            ? (q.suggestions as Array<Record<string, unknown>>)
            : [];
          const choices = suggestions.map((s) => ({ text: scrub(s?.text || "") }));
          const stem = scrub(q.text || "");
          if (!stem) continue;

          const externalId = makeHashId(stem, choices);
          let plan = plansByExternalId.get(externalId);
          if (!plan) {
            plan = {
              externalId,
              stemUrls: new Set(),
              explUrls: new Set(),
              projectedStemUrls: new Set(),
              projectedExplUrls: new Set(),
            };
            plansByExternalId.set(externalId, plan);
          }

          for (const src of rawStemUrls) {
            const r2Url = manifest.bySourceUrl[src];
            if (r2Url) {
              plan.stemUrls.add(r2Url);
              plan.projectedStemUrls.add(r2Url);
            } else {
              unresolvedSourceRefs++;
              if (!manifest.failed[src]) {
                plan.projectedStemUrls.add(
                  `https://media.hamame.app/qcm/${createHash("sha1").update(src, "utf8").digest("hex")}.png`
                );
              }
            }
          }

          for (const src of rawExplUrls) {
            const r2Url = manifest.bySourceUrl[src];
            if (r2Url) {
              plan.explUrls.add(r2Url);
              plan.projectedExplUrls.add(r2Url);
            } else {
              unresolvedSourceRefs++;
              if (!manifest.failed[src]) {
                plan.projectedExplUrls.add(
                  `https://media.hamame.app/qcm/${createHash("sha1").update(src, "utf8").digest("hex")}.png`
                );
              }
            }
          }
        }
      }
    }
  }

  return {
    plansByExternalId,
    foldersScanned,
    questionsScanned,
    questionsWithSourceImages,
    unresolvedSourceRefs,
  };
}

// --- Main ---

async function main() {
  const args = new Set(process.argv.slice(2));
  const wantApply = args.has("--apply");
  const allowProd = args.has("--allow-production");
  const isApply = wantApply && allowProd;

  if (wantApply && !allowProd) {
    throw new Error("Refusing to write to Supabase without both --apply and --allow-production.");
  }

  const manifest = loadManifest();
  const mirroredCount = Object.keys(manifest.bySourceUrl).length;
  const failedCount = Object.keys(manifest.failed).length;

  console.log(`Mode: ${isApply ? "APPLY (WILL WRITE TO SUPABASE)" : "DRY-RUN (READ-ONLY)"}`);
  console.log(`Manifest: ${mirroredCount} mirrored URLs | ${failedCount} failed/404 source URLs`);

  const collected = collectMbsetQuestionMedia(manifest);
  console.log(
    `Scanned ${collected.foldersScanned} hydrated folders (${collected.questionsScanned} raw questions, ${collected.questionsWithSourceImages} with source images -> ${collected.plansByExternalId.size} unique external_ids with mirrored R2 URLs, ${collected.unresolvedSourceRefs} unresolved refs)`
  );

  const datasourceUrl = buildDatasourceUrl();
  const prisma = new PrismaClient(datasourceUrl ? { datasourceUrl } : undefined);

  async function findBatchWithRetry(slice: string[]) {
    let lastErr: unknown;
    for (let attempt = 1; attempt <= 4; attempt++) {
      try {
        return await prisma.question.findMany({
          where: { externalId: { in: slice } },
          select: {
            id: true,
            externalId: true,
            bodyRichtext: true,
            explanationRichtext: true,
          },
        });
      } catch (err) {
        lastErr = err;
        if (attempt < 4) {
          await new Promise((r) => setTimeout(r, 1500 * attempt));
        }
      }
    }
    throw lastErr;
  }

  async function applyBatchUpdateWithRetry(
    updates: Array<{
      id: string;
      body_richtext: Prisma.InputJsonValue | null;
      explanation_richtext: Prisma.InputJsonValue | null;
    }>
  ): Promise<number> {
    if (updates.length === 0) return 0;
    const payloadJson = JSON.stringify(updates);
    let lastErr: unknown;
    for (let attempt = 1; attempt <= 4; attempt++) {
      try {
        const affected = await prisma.$executeRaw(
          Prisma.sql`
            UPDATE questions AS q
            SET
              body_richtext = COALESCE(v.body_richtext, q.body_richtext),
              explanation_richtext = COALESCE(v.explanation_richtext, q.explanation_richtext)
            FROM jsonb_to_recordset(${payloadJson}::jsonb) AS v(
              id uuid,
              body_richtext jsonb,
              explanation_richtext jsonb
            )
            WHERE q.id = v.id
          `
        );
        return Number(affected);
      } catch (err) {
        lastErr = err;
        if (attempt < 4) {
          await new Promise((r) => setTimeout(r, 1500 * attempt));
        }
      }
    }
    throw lastErr;
  }

  try {
    const externalIds = Array.from(collected.plansByExternalId.keys());
    let matchedInDb = 0;
    let notFoundInDb = 0;
    let alreadyUpToDate = 0;
    let willUpdateBodyCount = 0;
    let willUpdateExplCount = 0;
    let willUpdateTotalRows = 0;
    let totalBodyImgsToAdd = 0;
    let totalExplImgsToAdd = 0;
    let projBodyCount = 0;
    let projExplCount = 0;
    let projTotalRows = 0;
    let projBodyImgs = 0;
    let projExplImgs = 0;
    let updatedRows = 0;
    let sampleUpdatedId: string | null = null;

    for (let i = 0; i < externalIds.length; i += DB_BATCH_SIZE) {
      const slice = externalIds.slice(i, i + DB_BATCH_SIZE);
      const rows = await findBatchWithRetry(slice);

      const batchUpdates: Array<{
        id: string;
        body_richtext: Prisma.InputJsonValue | null;
        explanation_richtext: Prisma.InputJsonValue | null;
      }> = [];

      const foundSet = new Set<string>();
      for (const row of rows) {
        if (!row.externalId) continue;
        foundSet.add(row.externalId);
        matchedInDb++;

        const plan = collected.plansByExternalId.get(row.externalId);
        if (!plan) continue;

        const projBody = appendMissingImages(row.bodyRichtext, plan.projectedStemUrls);
        const projExpl = appendMissingImages(row.explanationRichtext, plan.projectedExplUrls);
        if (projBody || projExpl) {
          projTotalRows++;
          if (projBody) {
            projBodyCount++;
            projBodyImgs += projBody.addedCount;
          }
          if (projExpl) {
            projExplCount++;
            projExplImgs += projExpl.addedCount;
          }
        }

        const bodyPatch = appendMissingImages(row.bodyRichtext, plan.stemUrls);
        const explPatch = appendMissingImages(row.explanationRichtext, plan.explUrls);

        if (!bodyPatch && !explPatch) {
          if (!projBody && !projExpl) alreadyUpToDate++;
          continue;
        }

        willUpdateTotalRows++;
        if (bodyPatch) {
          willUpdateBodyCount++;
          totalBodyImgsToAdd += bodyPatch.addedCount;
        }
        if (explPatch) {
          willUpdateExplCount++;
          totalExplImgsToAdd += explPatch.addedCount;
        }

        if (isApply) {
          if (!sampleUpdatedId) sampleUpdatedId = row.id;
          batchUpdates.push({
            id: row.id,
            body_richtext: bodyPatch ? bodyPatch.nextDoc : null,
            explanation_richtext: explPatch ? explPatch.nextDoc : null,
          });
        }
      }

      if (isApply && batchUpdates.length > 0) {
        for (let j = 0; j < batchUpdates.length; j += 200) {
          const chunk = batchUpdates.slice(j, j + 200);
          updatedRows += await applyBatchUpdateWithRetry(chunk);
        }
        console.log(
          `  Progress: scanned ${Math.min(i + DB_BATCH_SIZE, externalIds.length)}/${externalIds.length} external_ids | updatedRows=${updatedRows}`
        );
      }

      notFoundInDb += slice.length - foundSet.size;
    }

    console.log("\n=== SUPABASE R2 MEDIA ATTACHMENT SUMMARY ===");
    console.log(`  Mirrored images in manifest (now):    ${mirroredCount}`);
    console.log(`  Failed/404 source URLs in manifest:   ${failedCount}`);
    console.log(`  Unique external_ids with MBset media: ${externalIds.length}`);
    console.log(`  Matched existing Supabase questions:  ${matchedInDb}`);
    console.log(`  Not found in Supabase:                ${notFoundInDb}`);
    console.log(`  Already have all images attached:     ${alreadyUpToDate}`);
    console.log(`  [Ready now from manifest]`);
    console.log(`    Questions to receive stem images:   ${willUpdateBodyCount} (+${totalBodyImgsToAdd} images)`);
    console.log(`    Questions to receive expl images:   ${willUpdateExplCount} (+${totalExplImgsToAdd} images)`);
    console.log(`    Total rows ready now:               ${willUpdateTotalRows}`);
    console.log(`  [Projected once mirror finishes]`);
    console.log(`    Questions to receive stem images:   ${projBodyCount} (+${projBodyImgs} images)`);
    console.log(`    Questions to receive expl images:   ${projExplCount} (+${projExplImgs} images)`);
    console.log(`    Total rows projected:               ${projTotalRows}`);
    if (isApply) {
      console.log(`  Rows updated in Supabase:             ${updatedRows}`);
      if (sampleUpdatedId) {
        console.log(`  Sample updated question ID:           ${sampleUpdatedId}`);
      }
    } else {
      console.log("  DRY-RUN complete — 0 rows written to Supabase.");
    }
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error("FATAL:", err instanceof Error ? err.message : err);
  process.exit(1);
});
