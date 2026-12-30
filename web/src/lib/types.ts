// Shapes mirror the backend response bodies (src/routes/*.ts) closely enough for the
// frontend's needs — not full 1:1 Prisma types, since several fields are intentionally
// omitted server-side (e.g. isCorrect, expectedAnswerText) depending on the endpoint.

export type QuestionType = "QCM" | "QCS" | "QROC" | "CLINICAL_CASE";

export interface Faculty {
  id: string;
  name: string;
  slug: string;
  rolloutStatus: string;
  minCoverageYearsRequired: number;
  trailerUrl?: string | null;
  createdAt: string;
}

export interface Year {
  id: string;
  facultyId: string;
  label: string;
  /** Study track (medecine | dentaire | pharmacie); null on pre-track rows. */
  track?: string | null;
  /** Modules under this year — grouped count from GET /faculties/:id/years. Absent from older backends. */
  moduleCount?: number;
  orderIndex: number;
  createdAt: string;
}

export interface CurriculumModule {
  id: string;
  yearId: string;
  name: string;
  orderIndex: number;
  _count?: { units?: number; lessons?: number };
}

export interface Unit {
  id: string;
  moduleId: string;
  name: string;
  orderIndex: number;
  _count?: { lessons?: number; questions?: number };
}

/** Parent chain added to curriculum list and lesson responses. Each level is present only once the response is scoped to it. */
export interface CurriculumContext {
  faculty: { id: string; name: string };
  year?: { id: string; label: string };
  module?: { id: string; name: string };
  unit?: { id: string; name: string };
}

/** Raw `source` values stored on questions (see prisma Question.source). */
export type QuestionSource = "official_exam" | "hamame_authored" | "ai_generated";

/** GET /api/questions/counts — live builder counts sharing the list filters. */
export interface QuestionCountsResponse {
  /** Count for the exact requested filter set (the live counter). */
  total: number;
  /** Per-unit counts for the module scope (unit selection excluded). Empty without moduleId. */
  byUnit: Array<{ unitId: string; count: number }>;
  /** Per-module counts for the year scope (module/unit selection excluded). Empty without yearId. */
  byModule: Array<{ moduleId: string; count: number; locked?: boolean }>;
  /** Distinct sittings actually present in scope (untagged rows excluded). */
  sittings: Array<{ examYear: number | null; sittingLabel: string | null; count: number }>;
  /** Distinct Résidanat facets present in scope (untagged rows excluded). Optional for backward compat with older API shapes. */
  byPeriod?: Array<{ period: string; count: number }>;
  byCategory?: Array<{ category: string; count: number }>;
  /** Topics — only returned once at least one specialty (category) is picked. */
  bySubcategory?: Array<{ subcategory: string; count: number }>;
  /** Sitting-year chips (year selection excluded), newest first. */
  byExamYear?: Array<{ examYear: number; count: number }>;
  /** "Whose paper" chips (faculty selection excluded), largest first. */
  byFaculty?: Array<{ facultyId: string; count: number; locked?: boolean }>;
  /** Externat sitting-faculty chips extracted from sittingLabel (largest first). */
  bySittingFaculty?: Array<{ faculty: string; count: number; locked?: boolean }>;
  /** Per-question-type breakdown (type filter excluded) for transparent QCS/QCM/QROC chips. */
  byType?: Array<{ type: QuestionType | string; count: number }>;
}

/** Sentinel value representing Externat questions without a specific faculty prefix. */
export const UNSPECIFIED_SITTING_FACULTY = "__UNSPECIFIED__";

/** Personal student progress rollup on a Pack, Module, or Cours. */
export interface PackProgress {
  resolved: number;
  correct: number;
  incorrect: number;
  unanswered: number;
  accuracy: number | null;
}

/** Faculty switcher option returned by GET /api/packs. */
export interface PackFacultyOption {
  slug: string;
  name: string;
  shortName: string;
  facultyId: string;
  sittingFaculty: string;
  externatCount: number;
  residanatCount: number;
}

export type PackDuration = "1m" | "3m" | "1y";

export interface DurationPriceBreakdown {
  originalDzd: number;
  finalDzd: number;
  perMonthDzd: number;
  endDate: string;
}

export interface PackPricingPayload {
  currency: "DZD";
  startingPriceDzd: number;
  isTotalDiscount: boolean;
  discountPercent: number;
  durations: Record<PackDuration, DurationPriceBreakdown>;
}

export interface PricingSettings {
  groupEnabled: boolean;
  groupMinSize: number;
  groupDiscountPercent: number;
  referralEnabled: boolean;
  referralDiscountPercent: number;
  referralRewardDays: number;
  referralRewardAiCredits: number;
}

export interface PackPaymentMethods {
  online: boolean;
  slickpay?: { isConfigured: boolean; mode: "sandbox" | "live" };
  /** `rip` / `account` / `key` are null when the WALLET_* env vars are not configured. */
  baridimob: { enabled: boolean; rip: string | null; beneficiary: string; isConfigured: boolean };
  ccp: { enabled: boolean; account: string | null; key: string | null; beneficiary: string; isConfigured: boolean };
  activationCode: { enabled: boolean };
  receiptUpload: boolean;
}

export interface PackQuoteMember {
  userId: string;
  email: string;
  fullName: string | null;
  isLeader: boolean;
}

export interface PackQuote {
  packSlug: string;
  duration: PackDuration;
  endDate: string;
  isFree: boolean;
  isTotalDiscount: boolean;
  unitPriceDzd: number;
  originalPriceDzd: number;
  discountDzd: number;
  finalPriceDzd: number;
  discountPercent: number;
  discountReason: "free" | "group" | "promo" | "referral" | null;
  appliedLabel: string | null;
  stackingNotice: string | null;
  promoCodeId: string | null;
  promoCode: string | null;
  referralUserId: string | null;
  referralCode: string | null;
  group: {
    memberCount: number;
    minSize: number;
    discountPercent: number;
    perStudentDzd: number;
    totalOriginalDzd: number;
    totalDiscountDzd: number;
    totalFinalDzd: number;
    members: PackQuoteMember[];
  } | null;
}

export interface PackOrderSummary {
  id: string;
  orderRef: string;
  packSlug: string;
  facultyName: string | null;
  facultySlug: string | null;
  yearLabel: string | null;
  duration: PackDuration;
  paymentMethod: "baridimob" | "ccp" | "edahabia_cib" | "slickpay" | "activation_code" | "promo_100";
  originalPriceDzd: number;
  discountDzd: number;
  finalPriceDzd: number;
  discountReason: string | null;
  promoCode?: string | null;
  groupMemberEmails?: PackQuoteMember[] | null;
  status: "pending" | "approved" | "rejected";
  providerCheckoutId?: string | null;
  decisionNote?: string | null;
  createdAt: string;
  approvedAt?: string | null;
  rejectedAt?: string | null;
  currentPeriodEnd?: string | null;
  subscriptionEndDate?: string | null;
  appliedLabel?: string | null;
}

/** GET /api/packs — single catalog card entry. */
export interface PackSummary {
  packKey: string;
  kind: "annales" | "externat" | "residanat";
  isFree: boolean;
  isPartialFree?: boolean;
  freeFacultyCount?: number;
  totalFacultyCount?: number;
  accessMode?: "free" | "premium" | "hidden";
  access?: "free" | "unlocked" | "locked";
  unlockedFacultyName?: string | null;
  pricing?: PackPricingPayload;
  yearLabel: string;
  yearNumber: number | null;
  facultyId: string | null;
  facultySlug: string | null;
  facultyName: string | null;
  shortFacultyName: string | null;
  sittingFaculty: string | null;
  totalQuestions: number;
  byType: { QCS: number; QCM: number; QROC: number };
  moduleCount: number;
  minExamYear: number | null;
  maxExamYear: number | null;
  examYearCount: number;
  progress: PackProgress;
}

/** GET /api/packs full payload. */
export interface PacksCatalogResponse {
  faculties: PackFacultyOption[];
  selectedFaculty: string | null;
  pricingSettings?: PricingSettings;
  allPacksFree?: boolean;
  packs: PackSummary[];
}

export interface PackCoursEntry {
  subcategory: string;
  total: number;
  progress: PackProgress;
}

export interface PackModuleEntry {
  category: string;
  total: number;
  byType?: Array<{ type: string; count: number }>;
  progress: PackProgress;
  cours: PackCoursEntry[];
}

export type ResidanatPillarKey = "fondamentales" | "medicale" | "chirurgicale";

export interface PackProgramPillar {
  key: ResidanatPillarKey;
  total: number;
  progress: PackProgress;
  modules: PackModuleEntry[];
}

/** GET /api/packs/:packKey — single pack drill-down with module -> cours tree & live facets. */
export interface PackDetail {
  packKey: string;
  kind: "annales" | "externat" | "residanat";
  isFree: boolean;
  isPartialFree?: boolean;
  freeFacultyCount?: number;
  totalFacultyCount?: number;
  accessMode?: "free" | "premium" | "hidden";
  access?: "free" | "unlocked" | "locked";
  lockedToSittingFaculty?: string | null;
  unlockedFacultyName?: string | null;
  pricing?: PackPricingPayload;
  tab?: "annales" | "externat_program";
  yearLabel: string;
  yearNumber: number | null;
  facultyId: string | null;
  facultySlug: string | null;
  facultyName: string | null;
  shortFacultyName: string | null;
  sittingFaculty: string | null;
  totalQuestions: number;
  progress: PackProgress;
  byType: Array<{ type: string; count: number }>;
  bySittingFaculty: Array<{ faculty: string; count: number }>;
  byPeriod: Array<{ period: string; count: number }>;
  byExamYear: Array<{ examYear: number; count: number }>;
  modules: PackModuleEntry[];
  programPillars?: PackProgramPillar[];
}

export interface LessonSummary {
  id: string;
  title: string;
  contentTier: string;
}

export interface LessonDetail {
  id: string;
  unitId: string;
  title: string;
  context?: CurriculumContext;
  contentTier: string;
  createdAt: string;
  currentVersion: {
    id: string;
    versionNumber: number;
    status: string;
    bodyRichtext: unknown;
    reviewedAt: string | null;
    createdAt: string;
  };
}

export interface QuestionOptionRef {
  id: string;
  bodyText: string;
  /** Position in the original paper (0 = A); explanations cite these letters. */
  orderIndex?: number;
}

export interface ClinicalCasePartRef {
  id: string;
  partOrder: number;
  promptText: string;
}

// GET /api/sessions/:id and POST /api/sessions — a single question as it appears
// inside a session (no isCorrect on options; that only ever appears in
// practice-mode answer feedback or the post-submission results endpoint).
export interface SessionQuestionEntry {
  sessionQuestionId: string;
  presentedOrder: number;
  question: {
    id: string;
    unitId: string;
    type: QuestionType;
    source: string;
    difficulty: string | null;
    bodyRichtext: unknown;
    /** P5 player chips (Phase 1 sitting taxonomy; paper-number suffixes fit sittingLabel). */
    examYear: number | null;
    sittingLabel: string | null;
    /** Specialty, cours, and épreuve facets. */
    category?: string | null;
    subcategory?: string | null;
    period?: string | null;
    unitName: string;
    moduleName: string;
  };
  options: QuestionOptionRef[];
  clinicalCaseParts: ClinicalCasePartRef[];
}

export interface SessionDetail {
  id: string;
  name: string;
  mode: "practice" | "exam";
  isOfficialMock: boolean;
  timeLimitSeconds: number | null;
  /** FR-15 result ordering chosen at creation ('random' unless explicitly set). */
  resultSort: "by_year" | "by_course" | "random";
  /** FR-16 toggle — false gates the results screen down to a plain score. */
  showStats: boolean;
  startedAt: string;
  completedAt: string | null;
  score: number | null;
  questions: SessionQuestionEntry[];
  /**
   * Derived creation-config echo (GET detail only) — stored settings plus scope
   * reconstructed from the questions actually served ("repeat my last quiz").
   * Absent on list entries; empty scope arrays on an empty-pool session.
   */
  config?: SessionConfigEcho;
}

/** GET /api/sessions/:id `config` — see SessionDetail.config. */
export interface SessionConfigEcho {
  mode: "practice" | "exam";
  /** Number of questions actually served (daily-limit truncation included). */
  size: number;
  timeLimitSeconds: number | null;
  resultSort: "by_year" | "by_course" | "random";
  showStats: boolean;
  questionTypes: string[];
  moduleIds: string[];
  unitIds: string[];
}

export interface AnswerAttemptResponse {
  id: string;
  sessionQuestionId: string;
  selectedOptionIds: string[] | null;
  freeTextAnswer: string | null;
  answeredAt: string;
  // Only present in practice mode (BR-4: exam mode gets no feedback until results).
  isCorrect?: boolean | null;
  explanation?: unknown;
  modelAnswer?: string | null;
  explanationLocked?: boolean;
  // Correct option ids, practice mode only — revealing these pre-submission in
  // exam mode would leak the answer key.
  correctOptionIds?: string[];
}

export interface QrocAiGradeResponse {
  verdict: "correct" | "partial" | "incorrect";
  scorePercent: number;
  matchedPoints: string[];
  missingPoints: string[];
  feedback: string;
  creditsRemainingToday?: number;
  dailyAllowance?: number;
  purchasedCredits?: number;
  isUnlimited?: boolean;
  resetAt?: string;
}

export interface SelfGradeResponse {
  attempt: {
    id: string;
    sessionQuestionId: string;
    freeTextAnswer: string | null;
    isCorrect: boolean;
    answeredAt: string;
  };
  sessionScore: number | null;
  gradedCount: number;
  correctCount: number;
  ungradedQrocCount: number;
}

/**
 * POST /api/ai/explain-answer — the explanation contract (zod-validated server
 * side). `incorrectOptions` carries one entry per suggested incorrect option,
 * and `limitations` is optional (omitted for gradable QCM/QCS).
 */
export interface AnswerExplanation {
  directExplanation: string;
  incorrectOptions: Array<{ optionLabel: string; optionText: string; whyIncorrect: string }>;
  keyReasoning: string;
  learningPoints: string[];
  limitations?: string | null;
}

export interface ExplainAnswerResponse {
  explanation: AnswerExplanation;
  cached?: boolean;
  creditsRemainingToday: number;
  dailyAllowance: number;
  purchasedCredits?: number;
  isUnlimited?: boolean;
  resetAt?: string;
  creditSource?: "daily" | "purchased" | "unrestricted" | "cache";
}

/**
 * GET /api/questions/:id/answer-stats — community pick-rates per option. * Aggregate-only: percentages are the share of past attempts selecting each
 * option (NOT correctness). `attempts` is always included so small samples are
 * visibly small; `options` is empty when there are no attempts yet.
 */
export interface AnswerStatsResponse {
  questionId: string;
  attempts: number;
  options: Array<{ optionId: string; percentage: number }>;
}

/** One unit's progress inside a history entry. */
export interface SessionHistoryUnit {
  unitId: string;
  unitName: string;
  moduleName: string;
  yearLabel: string;
  facultyName: string;
  total: number;
  answered: number;
  correct: number | null;
}

/** GET /api/sessions — own session history entry (totals + per-unit breakdown). */
export interface SessionHistoryEntry {
  id: string;
  name: string;
  mode: string;
  startedAt: string;
  completedAt: string | null;
  timeLimitSeconds?: number | null;
  score: number | null;
  totalQuestions?: number;
  gradedCount?: number | null;
  ungradedQrocCount?: number;
  stats: {
    total: number;
    answered: number;
    gradedCount?: number | null;
    ungradedQrocCount?: number;
    correct: number | null;
  };
  units: SessionHistoryUnit[];
}

/** GET /api/leaderboard — cohort snapshot row (fullName only, no PII). */
export interface LeaderboardEntry {
  rank: number;
  /** Score board: average score %; contributors board: sessions completed. */
  score: number;
  fullName: string;
  /** True only for the authenticated viewer's own row (boolean, never exposes userId). */
  isCurrentUser?: boolean;
}

export interface SessionContinuationInfo {
  remainingUnansweredCount: number;
  unitIds?: string[];
  moduleIds?: string[];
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

export interface SessionSummary {
  id: string;
  name: string;
  mode: string;
  startedAt: string;
  completedAt: string | null;
  timeLimitSeconds?: number | null;
  score: number | null;
  /** Present on submit/results responses (FR-16) — false hides detailed stats UI. */
  showStats?: boolean;
  /** Present on completed untimed practice results when scoped module/units have unanswered questions. */
  continuation?: SessionContinuationInfo | null;
}

// GET /api/progress/me
export interface ProgressSummary {
  streak: {
    currentStreakDays: number;
    longestStreakDays: number;
  };
  dailyGoal?: {
    dailyGoalQuestions: number;
    todayQuestionsCount: number;
    progressPercent: number;
    goalMet: boolean;
    dailyGoalMinutes?: number;
    minutesStudiedToday?: number;
  };
  totalCompletedSessions: number;
  averageScore: number | null;
  accuracy: number | null;
  recentActivity: RecentActivityItem[];
}

export type RecentActivityItem =
  | { type: "session"; id: string; name: string; mode: string; score: number | null; at: string }
  | { type: "lesson"; lessonId: string; title: string; at: string };

// GET /api/progress/qcm-stats — real counts for the profile "Statistiques QCM" grid.
export interface QcmStats {
  sessionsCompleted: number;
  totalQuestionsAnswered: number;
  correctCount: number;
  incorrectCount: number;
  accuracyRecent20: number | null;
  mockExamsCompleted: number;
  longestSessionDurationSeconds: number;
  averageSessionDurationSeconds: number;
  streakRecord: number;
}

// GET /api/progress/readiness — predictive exam-readiness (components are 0–100).
export interface ExamReadiness {
  insufficientData: boolean;
  score: number | null;
  label: "Needs work" | "On track" | "Exam ready" | null;
  components: {
    recentAccuracy: number | null;
    curriculumCoverage: number;
    consistency: number;
  };
  gradableAttemptCount: number;
  minAttemptsRequired: number;
  recommendedNextSession?: {
    unitId: string;
    unitName: string;
    moduleName: string;
    source: "recent_incorrect";
  } | null;
}

// GET /api/ai/credits
export interface AiCredits {
  dailyAllowance: number;
  usedToday: number;
  remainingToday: number;
  /** Bought with jetons; never expire, spent after the daily allowance. */
  purchasedCredits?: number;
  resetAt: string;
  /** Staff bypass: numeric fields are 0 and must not be shown as a quota. */
  isUnlimited?: boolean;
  /** remainingToday + purchasedCredits. */
  totalAvailable?: number;
  /** Server-computed; always false when isUnlimited, counts purchased credits. */
  lowBalance: boolean;
}

// GET /api/progress/modules/:id
export interface ModuleProgress {
  moduleId: string;
  totalLessons: number;
  completedLessons: number;
  percentage: number;
}

// GET /api/notes and POST /api/notes
export interface Note {
  id: string;
  questionId?: string | null;
  lessonId?: string | null;
  bodyText: string;
  /** Fixed-taxonomy tag slugs (see NOTE_TAG_META on the notes page). */
  tags: string[];
  isFavorite: boolean;
  createdAt: string;
  question: { id: string; label: string } | null;
  lesson: { id: string; title: string } | null;
}

// GET /api/plans, and the `plan` field nested in Subscription responses.
export interface Plan {
  id: string;
  name: string;
  priceDzd: number | null;
  billingPeriod: "monthly" | "yearly" | null;
  features: { description: string };
  isActive: boolean;
}

// GET /api/subscriptions/me/entitlements
export type EntitlementGrant =
  | {
      kind: "externat_year_faculty";
      yearIds: string[];
      yearLabel: string;
      sittingFaculty: string;
      moduleIds: string[];
    }
  | {
      kind: "residanat_faculty";
      facultyId: string;
      facultySlug: string;
      sittingFaculty: string;
      moduleIds: string[];
    }
  | {
      kind: "residanat_all";
    };

export interface PackAccess {
  kind: "externat" | "residanat";
  packKey: string;
  yearNumber: number | null;
  yearLabel: string;
  facultyId: string;
  facultySlug: string;
  facultyName: string;
  sittingFaculty: string;
}

export interface Entitlements {
  freeAnnalesUnlimited?: boolean;
  allPacksFree?: boolean;
  premium: {
    planName: string;
    currentPeriodEnd: string;
    facultyId: string | null;
    faculty: string | null;
    yearId: string | null;
    year: string | null;
    packAccess?: PackAccess | null;
    packAccesses?: PackAccess[];
    unrestricted?: boolean;
    allResidanatFaculties?: boolean;
  } | null;
  dailyQuestions: { limit: number; usedToday: number; remaining: number; resetAt: string; isUnlimited?: boolean };
  access?: {
    isFullPro: boolean;
    grants: EntitlementGrant[];
    unlockedYearIds: string[];
    unlockedModuleIds: string[];
    unlockedFacultyIds: string[];
    unlockedSittingFaculties: string[];
    dailyQuotaRemaining: number;
    dailyQuotaLimit: number;
    dailyQuotaUsed: number;
    canUseAdvancedFilters: boolean;
  };
}

// GET /api/wallet → premiumOffers / aiCreditPacks
export interface PremiumOffer {
  id: string;
  label: string;
  durationDays: number;
  priceJetons: number;
  priceDzd: number;
  badge: "recommended" | "best_value" | null;
  isCustomPrice?: boolean;
}

export interface AiCreditPack {
  id: string;
  label: string;
  credits: number;
  priceJetons: number;
  priceDzd: number;
  badge: "recommended" | "best_value" | null;
}

// GET /api/subscriptions/me and POST /api/subscriptions.
export interface Subscription {
  id: string;
  userId: string;
  planId: string;
  status: string;
  startedAt: string;
  currentPeriodEnd: string;
  cancelledAt: string | null;
  autoRenew: boolean;
  plan: Plan;
}

// GET /api/authoring/me/stats
export interface ContentStatusCounts {
  draft: number;
  pending_review: number;
  approved: number;
  rejected: number;
}

export interface ContributorStats {
  lessons: ContentStatusCounts;
  questions: ContentStatusCounts;
}

// POST /api/authoring/lessons response, and the `version` shape returned by
// POST /api/authoring/lesson/:versionId/submit.
export interface LessonDraft {
  id: string;
  unitId: string;
  title: string;
  contentTier: string;
  currentVersionId: string | null;
  createdAt: string;
}

export interface LessonVersionDraft {
  id: string;
  lessonId: string;
  bodyRichtext: unknown;
  versionNumber: number;
  status: string;
  authoredBy: string;
  reviewedBy: string | null;
  reviewedAt: string | null;
  reviewComment: string | null;
  createdAt: string;
}

// POST /api/authoring/questions response, and the `question` shape returned by
// POST /api/authoring/question/:id/submit.
export interface QuestionOptionDraft {
  id: string;
  questionId: string;
  bodyText: string;
  isCorrect: boolean;
  orderIndex: number;
}

export interface QuestionDraft {
  id: string;
  unitId: string;
  type: QuestionType;
  source: string;
  status: string;
  difficulty: string | null;
  bodyRichtext: unknown;
  explanationRichtext: unknown;
  authoredBy: string | null;
  reviewedBy: string | null;
  reviewedAt: string | null;
  reviewComment: string | null;
  createdAt: string;
  options: QuestionOptionDraft[];
  clinicalCaseParts: unknown[];
}

// GET /api/review/queue
export interface ReviewQuestionOption {
  id: string;
  label: string;
  text: string;
  isCorrect: boolean;
  orderIndex: number;
}

export type ReviewQueueItem =
  | {
      contentType: "lesson";
      id: string;
      lessonId: string;
      lessonTitle: string;
      snippet: string;
      authorFullName: string;
      createdAt: string;
    }
  | {
      contentType: "question";
      id: string;
      type: QuestionType;
      snippet: string;
      bodyText?: string;
      options?: ReviewQuestionOption[];
      explanationText?: string | null;
      authorFullName: string | null;
      createdAt: string;
    }
  | {
      contentType: "internship_review";
      id: string;
      title: string;
      category: string;
      rating: number;
      snippet: string;
      authorFullName: string | null;
      createdAt: string;
    };

export interface ReviewQueueResponse {
  items: ReviewQueueItem[];
  pagination: { page: number; limit: number; total: number };
}

export interface SessionResultItem {
  sessionQuestionId: string;
  presentedOrder: number;
  question: {
    id: string;
    type: QuestionType;
    source: string;
    difficulty: string | null;
    bodyRichtext: unknown;
    modelAnswer?: string | null;
  };
  studentAnswer: { selectedOptionIds: string[] | null; freeTextAnswer: string | null } | null;
  isCorrect: boolean | null;
  options: { id: string; bodyText: string; isCorrect: boolean; orderIndex?: number }[];
  clinicalCaseParts: {
    id: string;
    partOrder: number;
    promptText: string;
    expectedAnswerText: string | null;
  }[];
  explanation: unknown;
  modelAnswer?: string | null;
  explanationLocked?: boolean;
}

// GET /api/reviews/due — spaced-repetition items due now or earlier (reviews.routes.ts).
// `lesson`, `question`, and `flashcard` are mutually exclusive target descriptors.
// Locked targets omit answer keys or flashcard content.
export interface DueReviewItem {
  id: string;
  userId: string;
  moduleId: string | null;
  moduleName: string | null;
  locked: boolean;
  lessonId: string | null;
  questionId: string | null;
  flashcardId: string | null;
  dueAt: string;
  lastReviewedAt: string | null;
  easeFactor: number;
  lesson: { id: string; title: string } | null;
  question: {
    id: string;
    type: QuestionType;
    source: string;
    bodyRichtext: unknown;
    explanationRichtext: unknown;
    explanationLocked: boolean;
    category: string | null;
    sittingLabel: string | null;
    options: Array<{ id: string; bodyText: string; isCorrect?: boolean; orderIndex: number }>;
  } | null;
  flashcard: { id: string; front?: string; back?: string } | null;
}

export interface DueReviewsResponse {
  items: DueReviewItem[];
  totalDue: number;
  modules: Array<{ id: string; name: string }>;
  availableTypes?: Array<"question" | "lesson" | "flashcard">;
  stats: {
    totalQueued: number;
    masteredCount: number;
    dueLaterToday: number;
    nextDueAt: string | null;
    forecast: Array<{ date: string; count: number }>;
  };
}

// POST /api/reviews/:id/complete — response after submitting SM-2 quality rating.
export interface ReviewCompleteResponse {
  intervalDays: number;
  item: {
    id: string;
    dueAt: string;
    lastReviewedAt: string | null;
    easeFactor: number;
  };
}

// GET/PUT /api/reviews/settings — review schedule configuration.
export interface ReviewSettings {
  isEnabled: boolean;
  notificationsEnabled: boolean;
  scheduleDays: number[];
}

// GET /api/friends — accepted friendships, one row per friend.
export interface FriendSummary {
  id: string;
  fullName: string;
  profilePhotoUrl?: string | null;
}

// Server-derived relationship in GET /api/users/search rows. WHY (bug fix):
// the client's locally-loaded friend/request lists go stale the moment the
// OTHER person acts — they can accept your request while your search row
// still claimed "pending". This field is the database's truth at search
// time, so a chip can never be older than the search that produced it.
// pending_sent = I sent the request; pending_received = THEY sent it to me.
export type SearchRelationship = "none" | "friend" | "pending_sent" | "pending_received";

// GET /api/users/search — one row per matched account (≤10).
export interface UserSearchResult {
  id: string;
  fullName: string | null;
  profilePhotoUrl?: string | null;
  relationship: SearchRelationship;
}

// GET /api/users/:id/profile — a FRIEND's public profile. The progress block
// is the exact GET /api/progress/me payload (same backend builder — one
// accuracy surface, never a second implementation).
export interface FriendProfile {
  user: {
    id: string;
    fullName: string | null;
    facultyId: string | null;
    yearId: string | null;
    facultyName: string | null;
    yearLabel: string | null;
    wilaya: string | null;
    profilePhotoUrl: string | null;
    createdAt: string;
  };
  progress: ProgressSummary;
}

// GET/PUT /api/push/preferences — the 3 V1 push notification types plus the master
// switch (src/routes/push.routes.ts). No row on the backend = every field defaults true.
export interface PushPreferences {
  masterEnabled: boolean;
  dailyGoalReminder: boolean;
  streakAtRisk: boolean;
  badgeEarned: boolean;
}
