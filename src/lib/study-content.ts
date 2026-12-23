import type { Prisma, PrismaClient } from "@prisma/client";
import { canAccessQuestion, getUserEntitlements, resolvePremiumScope } from "./entitlements";
import { loadPackConfigsMap } from "./pack-scope";
import { resolveViewerUniversityId, universityScopeFilter } from "./university-scope";
import { ApiError } from "./errors";

export const sourceSelect = {
  examYear: true, category: true, sittingLabel: true, packFaculties: true,
  unit: { select: { module: { select: {
    id: true, name: true, yearId: true,
    year: { select: { label: true, facultyId: true, faculty: { select: { slug: true } } } },
  } } } },
} satisfies Prisma.QuestionSelect;

type Source = Prisma.QuestionGetPayload<{ select: typeof sourceSelect }>;

// Resolve once per response, including for a page of legacy generated cards.
export async function loadQuestionAccess(client: PrismaClient, userId: string) {
  const userEnt = await getUserEntitlements(client, userId);
  const premiumScope = await resolvePremiumScope(client, userId);
  const configsMap = await loadPackConfigsMap(client);
  return (source: Source) => {
    const { module } = source.unit;
    return canAccessQuestion({
      userEnt, premiumScope, configsMap,
      q: {
        yearId: module.yearId, yearLabel: module.year.label, moduleId: module.id,
        facultyId: module.year.facultyId, facultySlug: module.year.faculty.slug,
        examYear: source.examYear, sittingLabel: source.sittingLabel,
        packFaculties: source.packFaculties, category: source.category,
      },
    });
  };
}

export async function studyVisibility(client: PrismaClient, userId: string) {
  const universityId = await resolveViewerUniversityId(client, userId);
  const scope = {
    ...universityScopeFilter(universityId),
    unit: { module: { year: { faculty: { rolloutStatus: { in: ["beta", "live"] } } } } },
  };
  const question: Prisma.QuestionWhereInput = {
    ...scope, status: "approved",
    sessionQuestions: { none: { session: { userId, mode: "exam", completedAt: null } } },
  };
  const lesson: Prisma.LessonWhereInput = { ...scope, currentVersionId: { not: null } };
  const flashcard: Prisma.FlashcardWhereInput = {
    userId,
    AND: [
      { OR: [{ sourceQuestionId: null }, { sourceQuestion: question }] },
      { OR: [{ sourceLessonId: null }, { sourceLesson: lesson }] },
    ],
  };
  return { question, lesson, flashcard };
}

export async function requireStudyQuestion(client: PrismaClient, userId: string, id: string) {
  const { question } = await studyVisibility(client, userId);
  const source = await client.question.findFirst({
    where: { ...question, id },
    select: { ...sourceSelect, id: true, bodyRichtext: true, explanationRichtext: true },
  });
  if (!source) throw new ApiError(404, "QUESTION_NOT_FOUND", "Question unavailable.");
  const allowed = await loadQuestionAccess(client, userId);
  if (!allowed(source)) throw new ApiError(403, "PACK_REQUIRED", "This question requires an active pack.");
  return source;
}
