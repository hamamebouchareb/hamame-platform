// Session scoring rule, moved verbatim from finalizeSession
// (src/routes/sessions.routes.ts) so it is unit-testable without a database.
// Rule: score = % correct among ALL gradable (QCM/QCS) questions — QROC and
// clinical cases are excluded from both numerator and denominator (not
// auto-gradable). The denominator is every gradable question, answered or
// not: an unanswered gradable question counts as incorrect. Null (not 0)
// when nothing is gradable at all.

const AUTO_GRADABLE_TYPES = ["QCM", "QCS"] as const;

export function isAutoGradableType(type: string): boolean {
  return (AUTO_GRADABLE_TYPES as readonly string[]).includes(type);
}

// A partial QCM is incorrect, not fractional credit. Never award a point
// for matching an empty key or a malformed multi-key QCS.
export function gradeAnswer(
  type: string,
  options: readonly { id: string; isCorrect: boolean }[],
  selectedOptionIds: readonly string[]
): boolean | null {
  if (!isAutoGradableType(type)) return null;
  if (!selectedOptionIds.length || (type === "QCS" && selectedOptionIds.length !== 1)) return false;
  const correct = options.filter((option) => option.isCorrect);
  if (correct.length !== selectedOptionIds.length) return false;
  const selected = new Set(selectedOptionIds);
  return selected.size === correct.length && correct.every((option) => selected.has(option.id));
}

export interface ScorableQuestion {
  question: { id: string; type: string };
  attempts: { isCorrect: boolean | null }[];
}

export interface ComputeSessionScoreOptions {
  /**
   * When "practice" (untimed practice sessions only), compute the score over
   * ANSWERED gradable questions only (returns null if 0 answered).
   * Default / "exam" keeps every gradable question in the denominator so
   * unanswered gradable questions count as incorrect.
   */
  mode?: "practice" | "exam";
}

export interface SessionGradingSummary {
  score: number | null;
  correctCount: number;
  gradedCount: number;
  ungradedQrocCount: number;
}

/**
 * Unified session grading summary:
 * - Auto-gradable questions (QCM / QCS): in practice mode, only answered ones
 *   enter the denominator; in exam mode, all of them enter the denominator.
 * - QROC questions: self-graded QROCs (`isCorrect === true | false`) count 1 pt
 *   when true and 0 when false. Ungraded QROCs (`isCorrect === null`) are
 *   excluded from the graded denominator until the student self-grades them.
 */
export function computeSessionGradingSummary(
  questions: ScorableQuestion[],
  options?: ComputeSessionScoreOptions
): SessionGradingSummary {
  let gradedCount = 0;
  let correctCount = 0;
  let ungradedQrocCount = 0;

  for (const sq of questions) {
    const latest = sq.attempts[0] ?? null;
    if (isAutoGradableType(sq.question.type)) {
      if (options?.mode === "practice" && !latest) continue;
      gradedCount += 1;
      if (latest?.isCorrect === true) correctCount += 1;
    } else if (sq.question.type === "QROC") {
      if (latest && (latest.isCorrect === true || latest.isCorrect === false)) {
        gradedCount += 1;
        if (latest.isCorrect === true) correctCount += 1;
      } else {
        ungradedQrocCount += 1;
      }
    }
  }

  const score = gradedCount > 0 ? (correctCount / gradedCount) * 100 : null;
  return { score, correctCount, gradedCount, ungradedQrocCount };
}

export function computeSessionScore(
  questions: ScorableQuestion[],
  options?: ComputeSessionScoreOptions
): number | null {
  return computeSessionGradingSummary(questions, options).score;
}
