import { Prisma, PrismaClient } from "@prisma/client";
import { buildFacultyWhereClause, SLUG_TO_SITTING_FACULTY } from "./pack-scope";
import { universityScopeFilter } from "./university-scope";
import type { SimulationScope } from "./simulation-logic";

type DbClient = PrismaClient | Prisma.TransactionClient;

const VISIBLE_ROLLOUT_STATUSES = ["beta", "live"] as const;

export interface SimulationPoolInput {
  facultyId?: string | null;
  yearId?: string | null;
  moduleIds?: string[] | null;
  scope?: SimulationScope | null;
  viewerUniversityId?: string | null;
  includePlanned?: boolean;
}

export interface ResolvedSimulationPool {
  where: Prisma.QuestionWhereInput;
  facultySlug: string | null;
  sittingFaculty: string | null;
  yearLabel: string | null;
  yearFacultyId: string | null;
}

/**
 * Shared approved-question pool filter for scheduled simulations, custom
 * on-demand simulations, and admin pool previews.
 *
 * Matches BOTH direct faculty ownership (`unit.module.year.facultyId`) AND
 * Externat `packFaculties` / `sittingLabel` tagging (same convention as
 * questions.routes.ts / pack-scope.ts). All Prisma queries are sequential.
 */
export async function buildSimulationPoolWhere(
  client: DbClient,
  input: SimulationPoolInput
): Promise<ResolvedSimulationPool> {
  let facultySlug: string | null = null;
  let sittingFaculty: string | null = null;
  if (input.facultyId) {
    const fac = await client.faculty.findUnique({
      where: { id: input.facultyId },
      select: { slug: true },
    });
    facultySlug = fac?.slug ?? null;
    if (facultySlug && facultySlug !== "medicine") {
      sittingFaculty = SLUG_TO_SITTING_FACULTY[facultySlug] ?? null;
    }
  }

  let yearLabel: string | null = null;
  let yearFacultyId: string | null = null;
  if (input.yearId) {
    const yr = await client.year.findUnique({
      where: { id: input.yearId },
      select: { label: true, facultyId: true },
    });
    yearLabel = yr?.label ?? null;
    yearFacultyId = yr?.facultyId ?? null;
  }

  const andConditions: Prisma.QuestionWhereInput[] = [];

  if (!input.includePlanned) {
    andConditions.push({
      unit: {
        module: {
          year: {
            faculty: { rolloutStatus: { in: [...VISIBLE_ROLLOUT_STATUSES] } },
          },
        },
      },
    });
  }

  if (input.viewerUniversityId !== undefined) {
    andConditions.push(universityScopeFilter(input.viewerUniversityId));
  }

  if (input.scope === "annales") {
    andConditions.push({ examYear: { not: null } });
  }

  if (input.moduleIds && input.moduleIds.length > 0) {
    andConditions.push({ unit: { moduleId: { in: input.moduleIds } } });
  }

  if (input.yearId) {
    andConditions.push({ unit: { module: { yearId: input.yearId } } });
  }

  if (input.facultyId) {
    if (sittingFaculty) {
      andConditions.push({
        OR: [
          { unit: { module: { year: { facultyId: input.facultyId } } } },
          buildFacultyWhereClause(sittingFaculty),
        ],
      });
    } else if (!input.yearId || yearFacultyId === input.facultyId) {
      andConditions.push({
        unit: { module: { year: { facultyId: input.facultyId } } },
      });
    }
  }

  const where: Prisma.QuestionWhereInput = {
    status: "approved",
    ...(andConditions.length > 0 ? { AND: andConditions } : {}),
  };

  return {
    where,
    facultySlug,
    sittingFaculty,
    yearLabel,
    yearFacultyId,
  };
}
