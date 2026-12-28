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

export interface TwoSystemScorableQuestion {
  type: string;
  options?: readonly { id: string; isCorrect: boolean }[];
  selectedOptionIds?: readonly string[] | null;
  hasAttempt: boolean;
  isCorrect: boolean | null;
}

export interface TwoSystemScoreEntry {
  noteOutOf20: number | null;
  points: number;
  gradedCount: number;
}

export interface TwoSystemSessionScores {
  toutOuRien: TwoSystemScoreEntry;
  partiel: TwoSystemScoreEntry;
  ungradedQrocCount: number;
}

function roundTo2(value: number): number {
  return Math.round(value * 100) / 100;
}

/**
 * Partial-credit score in [0, 1] for a single question (strictly NO negative marking):
 * - QCS: ALWAYS binary (1 if exact match, 0 otherwise) — identical to Tout ou Rien.
 * - QCM: proportional credit `max(0, (correctSelected - wrongSelected) / totalCorrect)`
 *   clamped to [0, 1]. Exact match = 1, unanswered or empty key = 0.
 * - QROC: 1 when self-graded true, 0 when false (caller excludes null from denominator).
 */
export function scoreQuestionPartial(item: TwoSystemScorableQuestion): number {
  if (item.type === "QCS") {
    return item.isCorrect === true ? 1 : 0;
  }
  if (item.type === "QCM") {
    const opts = item.options ?? [];
    const selectedIds = item.selectedOptionIds ?? [];
    if (opts.length === 0) {
      return item.isCorrect === true ? 1 : 0;
    }
    const correctIds = new Set(opts.filter((o) => o.isCorrect).map((o) => o.id));
    if (correctIds.size === 0 || selectedIds.length === 0) return 0;
    const uniqueSelected = new Set(selectedIds);
    let tp = 0;
    let fp = 0;
    for (const id of uniqueSelected) {
      if (correctIds.has(id)) tp += 1;
      else fp += 1;
    }
    const raw = (tp - fp) / correctIds.size;
    return Math.min(1, Math.max(0, raw));
  }
  if (item.type === "QROC") {
    return item.isCorrect === true ? 1 : 0;
  }
  return 0;
}

/**
 * Computes ONLY the 2 approved scoring systems (Tout ou Rien & Partiel — NO Amélioré,
 * NO negative marking) on a /20 scale rounded to 2 decimal places:
 * - QCS: always binary in both Tout ou Rien and Partiel.
 * - QCM: binary in Tout ou Rien; proportional [0, 1] in Partiel.
 * - QROC: 1 if self-graded true, 0 if false, excluded from gradedCount while null.
 */
export function computeTwoSystemScores(
  questions: readonly TwoSystemScorableQuestion[],
  options?: ComputeSessionScoreOptions
): TwoSystemSessionScores {
  let gradedCount = 0;
  let toutOuRienPoints = 0;
  let partielPoints = 0;
  let ungradedQrocCount = 0;

  for (const item of questions) {
    if (isAutoGradableType(item.type)) {
      if (options?.mode === "practice" && !item.hasAttempt) continue;
      gradedCount += 1;
      if (item.isCorrect === true) toutOuRienPoints += 1;
      if (item.hasAttempt) {
        partielPoints += scoreQuestionPartial(item);
      }
    } else if (item.type === "QROC") {
      if (item.hasAttempt && (item.isCorrect === true || item.isCorrect === false)) {
        gradedCount += 1;
        const pt = item.isCorrect === true ? 1 : 0;
        toutOuRienPoints += pt;
        partielPoints += pt;
      } else {
        ungradedQrocCount += 1;
      }
    }
  }

  return {
    toutOuRien: {
      noteOutOf20: gradedCount > 0 ? roundTo2((toutOuRienPoints / gradedCount) * 20) : null,
      points: roundTo2(toutOuRienPoints),
      gradedCount,
    },
    partiel: {
      noteOutOf20: gradedCount > 0 ? roundTo2((partielPoints / gradedCount) * 20) : null,
      points: roundTo2(partielPoints),
      gradedCount,
    },
    ungradedQrocCount,
  };
}
