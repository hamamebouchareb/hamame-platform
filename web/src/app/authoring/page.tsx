"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { useAuthedPage } from "@/lib/useAuthedPage";
import { useLanguage } from "@/context/LanguageContext";
import { invalidateApiResourceCache, useApiResource } from "@/lib/useApiResource";
import { apiFetch, ApiError } from "@/lib/api";
import { cx } from "@/lib/cx";
import {
  Button,
  ButtonLink,
  Card,
  EmptyState,
  ErrorState,
  Input,
  LoadingSkeleton,
  PageShell,
  PaginationControls,
  Select,
  Textarea,
  useToast,
} from "@/components";
import type {
  ContributorStats,
  CurriculumModule,
  Faculty,
  LessonDraft,
  LessonVersionDraft,
  QuestionDraft,
  QuestionSource,
  Unit,
  Year,
} from "@/lib/types";

type StudioTab = "question" | "drafts" | "lesson" | "payouts";
type StudioQuestionType = "QCM" | "QCS" | "QROC";
type ContentTier = "official" | "hamame_plus";
type DraftStatusFilter = "submittable" | "pending_review" | "approved" | "rejected";
type DraftTypeFilter = "all" | "question" | "lesson";

const MIN_OPTIONS = 2;
const MAX_OPTIONS = 8;
const DEFAULT_OPTION_COUNT = 5;
const OPTION_LETTERS = ["A", "B", "C", "D", "E", "F", "G", "H"] as const;
const DRAFTS_PAGE_LIMIT = 15;
const SITTING_PRESETS = ["EMD", "Rattrapage", "Résidanat", "Synthèse", "Clinique"] as const;
const PERIOD_PRESETS = ["Biologie", "Clinique", "Chirurgie", "Médico-chirurgicale", "Sciences fondamentales"] as const;

interface OptionRow {
  bodyText: string;
  isCorrect: boolean;
}

interface CurriculumSelection {
  facultyId: string;
  yearId: string;
  moduleId: string;
  unitId: string;
  moduleName: string;
  unitName: string;
}

const EMPTY_CURRICULUM: CurriculumSelection = {
  facultyId: "",
  yearId: "",
  moduleId: "",
  unitId: "",
  moduleName: "",
  unitName: "",
};

interface AuthoringHierarchy {
  facultyId: string;
  yearId: string;
  moduleId: string;
  unitId: string;
  unitName: string;
  moduleName: string;
}

interface AuthoringQuestionDetail {
  id: string;
  unitId: string;
  type: StudioQuestionType;
  source: QuestionSource;
  status: string;
  difficulty: string | null;
  examYear: number | null;
  sittingLabel: string | null;
  period: string | null;
  universityId: string | null;
  bodyRichtext: unknown;
  explanationRichtext: unknown;
  modelAnswer?: string | null;
  reviewComment: string | null;
  options: Array<{ id: string; bodyText: string; isCorrect: boolean; orderIndex: number }>;
  hierarchy: AuthoringHierarchy;
}

interface AuthoringLessonDetail {
  lesson: {
    id: string;
    unitId: string;
    title: string;
    contentTier: ContentTier;
    universityId: string | null;
  };
  version: {
    id: string;
    lessonId: string;
    versionNumber: number;
    status: string;
    bodyRichtext: unknown;
    reviewComment: string | null;
    submittedAt: string | null;
    createdAt: string;
  };
  hierarchy: AuthoringHierarchy;
}

interface DraftListItem {
  id: string;
  type: "lesson" | "question";
  questionType?: string;
  title: string;
  unitName: string | null;
  moduleName: string | null;
  status: string;
  versionNumber: number | null;
  reviewComment: string | null;
  createdAt: string;
  submittedAt: string | null;
}

interface DraftsResponse {
  items: DraftListItem[];
  pagination: { page: number; limit: number; total: number };
}

interface PayoutRow {
  id: string;
  amountDzd: number;
  method: string;
  status: string;
  note: string | null;
  decisionNote: string | null;
  createdAt: string;
}

function defaultOptionRows(count = DEFAULT_OPTION_COUNT): OptionRow[] {
  return Array.from({ length: count }, () => ({ bodyText: "", isCorrect: false }));
}

function extractPlainText(richtext: unknown): string {
  if (!richtext || typeof richtext !== "object") return "";
  const doc = richtext as { text?: unknown; blocks?: Array<{ text?: unknown }> };
  if (typeof doc.text === "string") return doc.text;
  if (Array.isArray(doc.blocks)) {
    return doc.blocks
      .map((b) => (typeof b?.text === "string" ? b.text : ""))
      .filter(Boolean)
      .join("\n\n");
  }
  return "";
}

function statusBadgeStyle(status: string): string {
  switch (status) {
    case "approved":
      return "border-success/30 bg-success/10 text-success";
    case "pending_review":
      return "border-warning/30 bg-warning/10 text-warning";
    case "rejected":
      return "border-danger/30 bg-danger/10 text-danger";
    default:
      return "border-border bg-surface-2 text-text-secondary";
  }
}

/* -------------------------------------------------------------------------- */
/*  Reusable 4-Step Cascading Curriculum Picker (Zero Raw UUIDs)              */
/* -------------------------------------------------------------------------- */

function CurriculumUnitPicker({
  idPrefix,
  value,
  onChange,
  keepUnit,
  onKeepUnitChange,
  showKeepUnit = true,
}: {
  idPrefix: string;
  value: CurriculumSelection;
  onChange: (next: CurriculumSelection) => void;
  keepUnit?: boolean;
  onKeepUnitChange?: (checked: boolean) => void;
  showKeepUnit?: boolean;
}) {
  const { t } = useLanguage();
  const { data: facultiesData, isLoading: facultiesLoading } = useApiResource<{ faculties: Faculty[] }>("/faculties");
  const faculties = facultiesData?.faculties ?? [];

  const [yearsState, setYearsState] = useState<{ parentId: string; items: Year[] }>({ parentId: "", items: [] });
  const [modulesState, setModulesState] = useState<{ parentId: string; items: CurriculumModule[] }>({
    parentId: "",
    items: [],
  });
  const [unitsState, setUnitsState] = useState<{ parentId: string; items: Unit[] }>({ parentId: "", items: [] });

  useEffect(() => {
    if (!value.facultyId) return;
    let cancelled = false;
    apiFetch<{ years: Year[] }>(`/faculties/${value.facultyId}/years`)
      .then((res) => {
        if (!cancelled) setYearsState({ parentId: value.facultyId, items: res.years });
      })
      .catch(() => {
        if (!cancelled) setYearsState({ parentId: value.facultyId, items: [] });
      });
    return () => {
      cancelled = true;
    };
  }, [value.facultyId]);

  useEffect(() => {
    if (!value.yearId) return;
    let cancelled = false;
    apiFetch<{ modules: CurriculumModule[] }>(`/years/${value.yearId}/modules`)
      .then((res) => {
        if (!cancelled) setModulesState({ parentId: value.yearId, items: res.modules });
      })
      .catch(() => {
        if (!cancelled) setModulesState({ parentId: value.yearId, items: [] });
      });
    return () => {
      cancelled = true;
    };
  }, [value.yearId]);

  useEffect(() => {
    if (!value.moduleId) return;
    let cancelled = false;
    apiFetch<{ units: Unit[] }>(`/modules/${value.moduleId}/units`)
      .then((res) => {
        if (!cancelled) setUnitsState({ parentId: value.moduleId, items: res.units });
      })
      .catch(() => {
        if (!cancelled) setUnitsState({ parentId: value.moduleId, items: [] });
      });
    return () => {
      cancelled = true;
    };
  }, [value.moduleId]);

  const years = value.facultyId && yearsState.parentId === value.facultyId ? yearsState.items : [];
  const yearsLoading = Boolean(value.facultyId) && yearsState.parentId !== value.facultyId;

  const modules = value.yearId && modulesState.parentId === value.yearId ? modulesState.items : [];
  const modulesLoading = Boolean(value.yearId) && modulesState.parentId !== value.yearId;

  const units = value.moduleId && unitsState.parentId === value.moduleId ? unitsState.items : [];
  const unitsLoading = Boolean(value.moduleId) && unitsState.parentId !== value.moduleId;

  return (
    <div className="rounded-2xl border border-border bg-surface-2/60 p-4">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="flex h-6 w-6 items-center justify-center rounded-lg bg-success/15 text-success">
            <svg viewBox="0 0 20 20" className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden>
              <path d="M3 6.5L10 3l7 3.5-7 3.5-7-3.5z" strokeLinejoin="round" />
              <path d="M5 10.5V14c0 1.2 2.2 2.5 5 2.5s5-1.3 5-2.5v-3.5" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </span>
          <p className="text-meta font-semibold text-text-primary">{t("authoring.curriculumTitle")}</p>
        </div>

        {showKeepUnit && onKeepUnitChange && (
          <label className="inline-flex cursor-pointer items-center gap-2 rounded-full border border-border bg-surface px-3 py-1 text-caption font-medium text-text-secondary transition hover:border-success/40">
            <input
              type="checkbox"
              checked={Boolean(keepUnit)}
              onChange={(e) => onKeepUnitChange(e.target.checked)}
              className="h-3.5 w-3.5 rounded accent-success"
            />
            <span>{t("authoring.keepUnit")}</span>
          </label>
        )}
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Select
          id={`${idPrefix}-faculty`}
          label={t("authoring.facultyLabel")}
          fieldClassName="min-w-0"
          className="text-base sm:text-meta"
          value={value.facultyId}
          disabled={facultiesLoading}
          onChange={(e) => {
            onChange({
              facultyId: e.target.value,
              yearId: "",
              moduleId: "",
              unitId: "",
              moduleName: "",
              unitName: "",
            });
          }}
        >
          <option value="">{facultiesLoading ? t("authoring.loadingOptions") : t("authoring.selectFaculty")}</option>
          {faculties.map((f) => (
            <option key={f.id} value={f.id}>
              {f.name}
            </option>
          ))}
        </Select>

        <Select
          id={`${idPrefix}-year`}
          label={t("authoring.yearLabel")}
          fieldClassName="min-w-0"
          className="text-base sm:text-meta"
          value={value.yearId}
          disabled={!value.facultyId || yearsLoading}
          onChange={(e) => {
            onChange({
              ...value,
              yearId: e.target.value,
              moduleId: "",
              unitId: "",
              moduleName: "",
              unitName: "",
            });
          }}
        >
          <option value="">{yearsLoading ? t("authoring.loadingOptions") : t("authoring.selectYear")}</option>
          {years.map((y) => (
            <option key={y.id} value={y.id}>
              {y.label}
            </option>
          ))}
        </Select>

        <Select
          id={`${idPrefix}-module`}
          label={t("authoring.moduleLabel")}
          fieldClassName="min-w-0"
          className="text-base sm:text-meta"
          value={value.moduleId}
          disabled={!value.yearId || modulesLoading}
          onChange={(e) => {
            const nextId = e.target.value;
            const picked = modules.find((m) => m.id === nextId);
            onChange({
              ...value,
              moduleId: nextId,
              moduleName: picked?.name ?? "",
              unitId: "",
              unitName: "",
            });
          }}
        >
          <option value="">{modulesLoading ? t("authoring.loadingOptions") : t("authoring.selectModule")}</option>
          {modules.map((m) => (
            <option key={m.id} value={m.id}>
              {m.name}
            </option>
          ))}
        </Select>

        <Select
          id={`${idPrefix}-unit`}
          label={t("authoring.unitLabel")}
          fieldClassName="min-w-0"
          className="text-base sm:text-meta"
          value={value.unitId}
          disabled={!value.moduleId || unitsLoading}
          onChange={(e) => {
            const nextId = e.target.value;
            const picked = units.find((u) => u.id === nextId);
            onChange({
              ...value,
              unitId: nextId,
              unitName: picked?.name ?? "",
            });
          }}
        >
          <option value="">{unitsLoading ? t("authoring.loadingOptions") : t("authoring.selectUnit")}</option>
          {units.map((u) => (
            <option key={u.id} value={u.id}>
              {u.name}
            </option>
          ))}
        </Select>
      </div>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/*  Tab 1: Side-by-Side Question Studio (Editor + Sticky Live Student Preview)*/
/* -------------------------------------------------------------------------- */

function QuestionStudio({
  isAdmin,
  editingQuestion,
  onClearEdit,
  onMutated,
}: {
  isAdmin: boolean;
  editingQuestion: AuthoringQuestionDetail | null;
  onClearEdit: () => void;
  onMutated: () => void;
}) {
  const { t } = useLanguage();
  const { success, error: toastError } = useToast();

  const [curriculum, setCurriculum] = useState<CurriculumSelection>(EMPTY_CURRICULUM);
  const [keepUnit, setKeepUnit] = useState(true);
  const [type, setType] = useState<StudioQuestionType>("QCM");
  const [source, setSource] = useState<QuestionSource>("hamame_authored");
  const [difficulty, setDifficulty] = useState("");
  const [examYear, setExamYear] = useState("");
  const [sittingLabel, setSittingLabel] = useState("");
  const [period, setPeriod] = useState("");
  const [body, setBody] = useState("");
  const [explanation, setExplanation] = useState("");
  const [modelAnswer, setModelAnswer] = useState("");
  const [options, setOptions] = useState<OptionRow[]>(() => defaultOptionRows());
  const [showMobilePreview, setShowMobilePreview] = useState(false);
  const [busyAction, setBusyAction] = useState<"draft" | "submit" | "publish" | null>(null);
  const [formError, setFormError] = useState<string | null>(null);

  // Sync incoming edit item cleanly using key-based reset pattern (via prevId state).
  const [loadedEditId, setLoadedEditId] = useState<string | null>(null);
  const incomingId = editingQuestion?.id ?? null;
  if (incomingId !== loadedEditId) {
    setLoadedEditId(incomingId);
    setFormError(null);
    if (editingQuestion) {
      setCurriculum({
        facultyId: editingQuestion.hierarchy.facultyId,
        yearId: editingQuestion.hierarchy.yearId,
        moduleId: editingQuestion.hierarchy.moduleId,
        unitId: editingQuestion.hierarchy.unitId,
        moduleName: editingQuestion.hierarchy.moduleName,
        unitName: editingQuestion.hierarchy.unitName,
      });
      setType(editingQuestion.type === "QCS" || editingQuestion.type === "QROC" ? editingQuestion.type : "QCM");
      setSource(editingQuestion.source);
      setDifficulty(editingQuestion.difficulty ?? "");
      setExamYear(editingQuestion.examYear ? String(editingQuestion.examYear) : "");
      setSittingLabel(editingQuestion.sittingLabel ?? "");
      setPeriod(editingQuestion.period ?? "");
      setBody(extractPlainText(editingQuestion.bodyRichtext));
      setExplanation(extractPlainText(editingQuestion.explanationRichtext));
      setModelAnswer(editingQuestion.modelAnswer ?? "");
      setOptions(
        editingQuestion.options.length >= MIN_OPTIONS
          ? editingQuestion.options.map((o) => ({ bodyText: o.bodyText, isCorrect: o.isCorrect }))
          : defaultOptionRows()
      );
    }
  }

  const isEditing = Boolean(editingQuestion);
  const showOptions = type === "QCM" || type === "QCS";
  const correctCount = options.filter((o) => o.isCorrect).length;

  function handleTypeChange(nextType: StudioQuestionType) {
    setType(nextType);
    setFormError(null);
    if (nextType === "QCS") {
      // Enforce single-choice: retain only the first marked option if multiple were checked.
      setOptions((prev) => {
        const firstCorrectIdx = prev.findIndex((o) => o.isCorrect);
        if (firstCorrectIdx === -1) return prev;
        return prev.map((o, idx) => ({ ...o, isCorrect: idx === firstCorrectIdx }));
      });
    }
  }

  function toggleCorrect(index: number) {
    setFormError(null);
    setOptions((prev) => {
      if (type === "QCS") {
        return prev.map((row, idx) => ({ ...row, isCorrect: idx === index }));
      }
      return prev.map((row, idx) => (idx === index ? { ...row, isCorrect: !row.isCorrect } : row));
    });
  }

  function updateOptionText(index: number, bodyText: string) {
    setOptions((prev) => prev.map((row, idx) => (idx === index ? { ...row, bodyText } : row)));
  }

  function addOption() {
    setOptions((prev) => (prev.length >= MAX_OPTIONS ? prev : [...prev, { bodyText: "", isCorrect: false }]));
  }

  function removeOption(index: number) {
    setOptions((prev) => (prev.length <= MIN_OPTIONS ? prev : prev.filter((_, idx) => idx !== index)));
  }

  function resetAfterCreate() {
    if (!keepUnit) {
      setCurriculum(EMPTY_CURRICULUM);
    }
    setBody("");
    setExplanation("");
    setModelAnswer("");
    setOptions(defaultOptionRows());
    setFormError(null);
  }

  function validateForm(): string | null {
    if (!curriculum.unitId) return t("authoring.selectUnitRequired");
    if (!body.trim()) return t("authoring.bodyPlaceholder");
    if (!explanation.trim()) return t("authoring.explanationPlaceholder");

    if (showOptions) {
      if (options.length < MIN_OPTIONS || options.some((o) => o.bodyText.trim().length === 0)) {
        return t("authoring.everyOption");
      }
      if (type === "QCM" && correctCount < 1) {
        return t("authoring.needOneCorrectQcm");
      }
      if (type === "QCS" && correctCount !== 1) {
        return t("authoring.needExactOneQcs");
      }
    }
    return null;
  }

  async function submitQuestion(mode: "draft" | "submit" | "publish") {
    const validationErr = validateForm();
    if (validationErr) {
      setFormError(validationErr);
      return;
    }

    setFormError(null);
    setBusyAction(mode);

    const parsedYear = examYear.trim() ? Number.parseInt(examYear.trim(), 10) : null;
    const payload: Record<string, unknown> = {
      unitId: curriculum.unitId,
      type,
      source,
      difficulty: difficulty || null,
      examYear: Number.isFinite(parsedYear) ? parsedYear : null,
      sittingLabel: sittingLabel.trim() || null,
      period: period.trim() || null,
      bodyRichtext: { text: body.trim() },
      explanationRichtext: { text: explanation.trim() },
      modelAnswer: type === "QROC" ? (modelAnswer.trim() || null) : null,
      ...(showOptions
        ? {
            options: options.map((row, idx) => ({
              bodyText: row.bodyText.trim(),
              isCorrect: row.isCorrect,
              orderIndex: idx,
            })),
          }
        : {}),
      ...(mode === "publish" && !isEditing ? { publishNow: true } : {}),
    };

    try {
      if (isEditing && editingQuestion) {
        await apiFetch<{ question: QuestionDraft }>(`/authoring/question/${editingQuestion.id}`, {
          method: "PUT",
          body: JSON.stringify(payload),
        });
        if (mode === "submit") {
          await apiFetch<{ question: QuestionDraft }>(`/authoring/question/${editingQuestion.id}/submit`, {
            method: "POST",
          });
          success({ title: t("authoring.toastResubmitted") });
        } else {
          success({ title: t("authoring.toastUpdated") });
        }
        onClearEdit();
        resetAfterCreate();
        onMutated();
      } else {
        const created = await apiFetch<{ question: QuestionDraft }>("/authoring/questions", {
          method: "POST",
          body: JSON.stringify(payload),
        });
        if (mode === "submit") {
          await apiFetch<{ question: QuestionDraft }>(`/authoring/question/${created.question.id}/submit`, {
            method: "POST",
          });
          success({ title: t("authoring.toastCreatedSubmitted") });
        } else if (mode === "publish") {
          success({ title: t("authoring.toastPublished") });
        } else {
          success({ title: t("authoring.toastDraftSaved") });
        }
        resetAfterCreate();
        onMutated();
      }
    } catch (err) {
      const msg = err instanceof ApiError ? err.message : t("auth.genericError");
      setFormError(msg);
      toastError({ title: msg });
    } finally {
      setBusyAction(null);
    }
  }

  function difficultyLabel(val: string): string {
    if (val === "easy") return t("authoring.difficultyEasy");
    if (val === "medium") return t("authoring.difficultyMedium");
    if (val === "hard") return t("authoring.difficultyHard");
    return "";
  }

  const typeHint =
    type === "QCM"
      ? t("authoring.typeQcmHint")
      : type === "QCS"
        ? t("authoring.typeQcsHint")
        : t("authoring.typeQrocHint");

  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-12 lg:items-start">
      {/* LEFT — 7 COLS EDITOR */}
      <div className="flex min-w-0 flex-col gap-5 lg:col-span-7">
        {isEditing && editingQuestion?.reviewComment && (
          <div className="rounded-2xl border border-warning/40 bg-warning/10 p-4">
            <p className="text-caption font-semibold uppercase tracking-wide text-warning">
              {t("authoring.reviewerFeedback")}
            </p>
            <p className="mt-1 text-body text-text-primary">{editingQuestion.reviewComment}</p>
          </div>
        )}

        <CurriculumUnitPicker
          idPrefix="question"
          value={curriculum}
          onChange={setCurriculum}
          keepUnit={keepUnit}
          onKeepUnitChange={setKeepUnit}
          showKeepUnit={!isEditing}
        />

        <Card className="rounded-2xl p-5 shadow-sm">
          {/* Segmented Question Type Selector */}
          <div>
            <p className="text-meta font-semibold text-text-primary">{t("authoring.typeLabel")}</p>
            <div className="mt-2 grid grid-cols-3 gap-2 rounded-xl border border-border bg-surface-2 p-1">
              {(["QCM", "QCS", "QROC"] as const).map((item) => {
                const active = type === item;
                return (
                  <button
                    key={item}
                    type="button"
                    onClick={() => handleTypeChange(item)}
                    className={cx(
                      "rounded-lg px-3 py-2 text-meta font-semibold transition",
                      active
                        ? "bg-success text-white shadow-sm"
                        : "text-text-secondary hover:bg-surface hover:text-text-primary"
                    )}
                  >
                    {item}
                  </button>
                );
              })}
            </div>
            <p className="mt-1.5 text-caption text-text-tertiary">{typeHint}</p>
          </div>

          {/* Question Stem */}
          <div className="mt-5">
            <div className="mb-1.5 flex items-center justify-between">
              <label htmlFor="studio-question-body" className="text-meta font-semibold text-text-primary">
                {t("authoring.bodyQ")}
              </label>
              <span className="text-caption text-text-tertiary">
                {t("authoring.charsCount", { n: body.trim().length })}
              </span>
            </div>
            <Textarea
              id="studio-question-body"
              rows={4}
              className="text-base sm:text-meta"
              value={body}
              onChange={(e) => setBody(e.target.value)}
              placeholder={t("authoring.bodyPlaceholder")}
            />
          </div>

          {/* Interactive A-E Option Builder */}
          {showOptions && (
            <div className="mt-5">
              <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
                <p className="text-meta font-semibold text-text-primary">{t("authoring.optionsHeader")}</p>
                <span
                  className={cx(
                    "rounded-full border px-2.5 py-0.5 text-caption font-semibold",
                    (type === "QCM" && correctCount >= 1) || (type === "QCS" && correctCount === 1)
                      ? "border-success/30 bg-success/10 text-success"
                      : "border-warning/30 bg-warning/10 text-warning"
                  )}
                >
                  {type === "QCS"
                    ? t("authoring.correctCountQcs")
                    : t("authoring.correctCountQcm", { n: correctCount })}
                </span>
              </div>

              <div className="flex flex-col gap-2.5">
                {options.map((row, index) => {
                  const letter = OPTION_LETTERS[index] ?? String(index + 1);
                  return (
                    <div
                      key={index}
                      className={cx(
                        "flex min-w-0 items-center gap-2.5 rounded-xl border p-2 transition",
                        row.isCorrect
                          ? "border-success/60 bg-success/[0.06]"
                          : "border-border bg-surface-2/40 hover:border-border-strong"
                      )}
                    >
                      <button
                        type="button"
                        onClick={() => toggleCorrect(index)}
                        title={t("authoring.correctTitle")}
                        aria-pressed={row.isCorrect}
                        className={cx(
                          "flex h-9 w-9 shrink-0 items-center justify-center rounded-full border text-meta font-bold transition",
                          row.isCorrect
                            ? "border-success bg-success text-white shadow-sm"
                            : "border-border bg-surface text-text-secondary hover:border-success/60 hover:text-success"
                        )}
                      >
                        {row.isCorrect ? (
                          <svg viewBox="0 0 20 20" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2.5" aria-hidden>
                            <path d="M4.5 10.5l3.5 3.5L15.5 6.5" strokeLinecap="round" strokeLinejoin="round" />
                          </svg>
                        ) : (
                          letter
                        )}
                      </button>

                      <input
                        id={`studio-option-${index}`}
                        type="text"
                        value={row.bodyText}
                        onChange={(e) => updateOptionText(index, e.target.value)}
                        placeholder={t("authoring.optionPlaceholder", { letter })}
                        className="min-w-0 flex-1 bg-transparent px-1 py-1.5 text-base text-text-primary placeholder:text-text-tertiary focus:outline-none sm:text-meta"
                      />

                      {options.length > MIN_OPTIONS && (
                        <button
                          type="button"
                          onClick={() => removeOption(index)}
                          aria-label={t("authoring.remove")}
                          className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-text-tertiary transition hover:bg-danger/10 hover:text-danger"
                        >
                          <svg viewBox="0 0 20 20" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
                            <path d="M6 6l8 8M14 6l-8 8" strokeLinecap="round" />
                          </svg>
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>

              {options.length < MAX_OPTIONS && (
                <Button variant="outline" size="sm" type="button" onClick={addOption} className="mt-3">
                  + {t("authoring.addOption")}
                </Button>
              )}
            </div>
          )}

          {/* Model Answer (QROC only) */}
          {type === "QROC" && (
            <div className="mt-5">
              <div className="mb-1.5 flex items-center justify-between">
                <label htmlFor="studio-question-model-answer" className="text-meta font-semibold text-text-primary">
                  {t("authoring.modelAnswerLabel")}
                </label>
                <span className="text-caption tabular-nums text-text-tertiary">
                  {modelAnswer.length} / 4000
                </span>
              </div>
              <Textarea
                id="studio-question-model-answer"
                rows={4}
                maxLength={4000}
                className="text-[16px] sm:text-meta"
                value={modelAnswer}
                onChange={(e) => setModelAnswer(e.target.value)}
                placeholder={t("authoring.modelAnswerPlaceholder")}
              />
            </div>
          )}

          {/* Explanation */}
          <div className="mt-5">
            <div className="mb-1.5 flex items-center justify-between">
              <label htmlFor="studio-question-explanation" className="text-meta font-semibold text-text-primary">
                {t("authoring.explanation")}
              </label>
              <span className="text-caption text-text-tertiary">
                {t("authoring.charsCount", { n: explanation.trim().length })}
              </span>
            </div>
            <Textarea
              id="studio-question-explanation"
              rows={4}
              className="text-base sm:text-meta"
              value={explanation}
              onChange={(e) => setExplanation(e.target.value)}
              placeholder={t("authoring.explanationPlaceholder")}
            />
          </div>
        </Card>

        {/* Exam Metadata & Filters Card */}
        <Card className="rounded-2xl p-5 shadow-sm">
          <p className="text-meta font-semibold text-text-primary">{t("authoring.metadataTitle")}</p>
          <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
            <Select
              id="studio-source"
              label={t("authoring.sourceLabel")}
              fieldClassName="min-w-0"
              className="text-base sm:text-meta"
              value={source}
              onChange={(e) => setSource(e.target.value as QuestionSource)}
            >
              <option value="official_exam">{t("authoring.sourceOfficial")}</option>
              <option value="hamame_authored">{t("authoring.sourceHamame")}</option>
              <option value="ai_generated">{t("authoring.sourceAi")}</option>
            </Select>

            <Select
              id="studio-difficulty"
              label={t("authoring.difficultyLabel")}
              fieldClassName="min-w-0"
              className="text-base sm:text-meta"
              value={difficulty}
              onChange={(e) => setDifficulty(e.target.value)}
            >
              <option value="">{t("authoring.difficultyNone")}</option>
              <option value="easy">{t("authoring.difficultyEasy")}</option>
              <option value="medium">{t("authoring.difficultyMedium")}</option>
              <option value="hard">{t("authoring.difficultyHard")}</option>
            </Select>

            <Input
              id="studio-exam-year"
              label={t("authoring.examYearLabel")}
              fieldClassName="min-w-0"
              className="text-base sm:text-meta"
              type="number"
              min={1990}
              max={2035}
              value={examYear}
              onChange={(e) => setExamYear(e.target.value)}
              placeholder={t("authoring.examYearPlaceholder")}
            />

            <div className="min-w-0">
              <Input
                id="studio-sitting-label"
                label={t("authoring.sittingLabel")}
                className="text-base sm:text-meta"
                type="text"
                list="studio-sitting-presets"
                maxLength={80}
                value={sittingLabel}
                onChange={(e) => setSittingLabel(e.target.value)}
                placeholder={t("authoring.sittingPlaceholder")}
              />
              <datalist id="studio-sitting-presets">
                {SITTING_PRESETS.map((preset) => (
                  <option key={preset} value={preset} />
                ))}
              </datalist>
            </div>

            <div className="min-w-0 sm:col-span-2">
              <Input
                id="studio-period"
                label={t("authoring.periodLabel")}
                className="text-base sm:text-meta"
                type="text"
                list="studio-period-presets"
                maxLength={80}
                value={period}
                onChange={(e) => setPeriod(e.target.value)}
                placeholder={t("authoring.periodPlaceholder")}
              />
              <datalist id="studio-period-presets">
                {PERIOD_PRESETS.map((preset) => (
                  <option key={preset} value={preset} />
                ))}
              </datalist>
            </div>
          </div>

          {formError && <ErrorState message={formError} className="mt-4" />}

          {/* Action Bar */}
          <div className="mt-5 flex flex-wrap items-center justify-end gap-2.5 border-t border-border pt-4">
            {isEditing ? (
              <>
                <Button
                  type="button"
                  variant="outline"
                  disabled={busyAction !== null}
                  onClick={() => submitQuestion("draft")}
                >
                  {busyAction === "draft" ? t("authoring.saving") : t("authoring.saveChanges")}
                </Button>
                <Button
                  type="button"
                  disabled={busyAction !== null}
                  onClick={() => submitQuestion("submit")}
                >
                  {busyAction === "submit" ? t("authoring.submitting") : t("authoring.saveAndResubmit")}
                </Button>
              </>
            ) : (
              <>
                <Button
                  type="button"
                  variant="outline"
                  disabled={busyAction !== null}
                  onClick={() => submitQuestion("draft")}
                >
                  {busyAction === "draft" ? t("authoring.saving") : t("authoring.saveDraft")}
                </Button>
                <Button
                  type="button"
                  disabled={busyAction !== null}
                  onClick={() => submitQuestion("submit")}
                >
                  {busyAction === "submit" ? t("authoring.submitting") : t("authoring.createAndSubmit")}
                </Button>
                {isAdmin && (
                  <button
                    type="button"
                    disabled={busyAction !== null}
                    onClick={() => submitQuestion("publish")}
                    className="inline-flex items-center gap-1.5 rounded-full bg-success px-5 py-2.5 text-meta font-semibold text-white shadow-sm transition hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    <svg viewBox="0 0 20 20" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
                      <path d="M5 10.5l3.5 3.5L15 6.5" strokeLinecap="round" strokeLinejoin="round" />
                    </svg>
                    {busyAction === "publish" ? t("authoring.publishing") : t("authoring.publishNow")}
                  </button>
                )}
              </>
            )}
          </div>
        </Card>
      </div>

      {/* RIGHT — 5 COLS STICKY LIVE STUDENT PREVIEW (Collapsible on mobile/tablet) */}
      <aside className="min-w-0 lg:sticky lg:top-24 lg:col-span-5">
        <button
          type="button"
          aria-expanded={showMobilePreview}
          onClick={() => setShowMobilePreview((prev) => !prev)}
          className="mb-3 flex w-full items-center justify-between gap-2 rounded-2xl border border-border bg-surface px-4 py-3 text-meta font-semibold text-text-primary shadow-sm transition hover:border-border-strong lg:hidden"
        >
          <span className="inline-flex items-center gap-2">
            <svg viewBox="0 0 20 20" className="h-4 w-4 text-success" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden>
              <path d="M2.5 10s2.8-5 7.5-5 7.5 5 7.5 5-2.8 5-7.5 5-7.5-5-7.5-5z" strokeLinejoin="round" />
              <circle cx="10" cy="10" r="2.2" />
            </svg>
            <span>{t("authoring.togglePreview")}</span>
          </span>
          <svg
            viewBox="0 0 20 20"
            className={cx("h-4 w-4 text-text-secondary transition-transform", showMobilePreview && "rotate-180")}
            fill="none"
            stroke="currentColor"
            strokeWidth="1.8"
            aria-hidden
          >
            <path d="M5.5 7.5L10 12l4.5-4.5" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </button>

        <div className={cx("overflow-hidden rounded-2xl border border-border bg-surface shadow-sm", !showMobilePreview && "hidden lg:block")}>
          <div className="flex items-center justify-between gap-2 border-b border-border bg-surface-2/70 px-4 py-3">
            <div className="flex min-w-0 items-center gap-2">
              <span className="h-2 w-2 shrink-0 rounded-full bg-success" />
              <p className="truncate text-caption font-semibold uppercase tracking-wide text-text-secondary">
                {t("authoring.previewTitle")}
              </p>
            </div>
            <span className="shrink-0 rounded-full border border-success/30 bg-success/10 px-2.5 py-0.5 text-caption font-semibold text-success">
              {type}
            </span>
          </div>

          <div className="p-5">
            {/* Breadcrumb & Metadata Chips */}
            <div className="flex flex-wrap items-center gap-1.5">
              {(curriculum.moduleName || curriculum.unitName) && (
                <span className="max-w-full truncate rounded-full bg-surface-2 px-2.5 py-0.5 text-caption font-medium text-text-secondary">
                  {[curriculum.moduleName, curriculum.unitName].filter(Boolean).join(" · ")}
                </span>
              )}
              {difficulty && (
                <span className="rounded-full border border-border bg-surface-2 px-2.5 py-0.5 text-caption font-medium text-text-secondary">
                  {difficultyLabel(difficulty)}
                </span>
              )}
              {(examYear || sittingLabel) && (
                <span className="rounded-full border border-accent-suivi/30 bg-accent-suivi/10 px-2.5 py-0.5 text-caption font-medium text-accent-soft">
                  {[examYear, sittingLabel].filter(Boolean).join(" · ")}
                </span>
              )}
              {period && (
                <span className="rounded-full border border-border bg-surface-2 px-2.5 py-0.5 text-caption font-medium text-text-tertiary">
                  {period}
                </span>
              )}
            </div>

            {/* Live Stem */}
            <div className="mt-4">
              {body.trim() ? (
                <p className="whitespace-pre-wrap text-body font-medium leading-relaxed text-text-primary">
                  {body}
                </p>
              ) : (
                <p className="italic text-body text-text-tertiary">{t("authoring.previewEmptyStem")}</p>
              )}
            </div>

            {/* Live Options / QROC Box */}
            {showOptions ? (
              <div className="mt-4 flex flex-col gap-2">
                {options.map((opt, idx) => {
                  const letter = OPTION_LETTERS[idx] ?? String(idx + 1);
                  return (
                    <div
                      key={idx}
                      className={cx(
                        "flex items-start gap-2.5 rounded-xl border px-3 py-2.5 text-meta transition",
                        opt.isCorrect
                          ? "border-success/50 bg-success/10 text-text-primary"
                          : "border-border bg-surface-2/40 text-text-secondary"
                      )}
                    >
                      <span
                        className={cx(
                          "mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-caption font-bold",
                          opt.isCorrect
                            ? "bg-success text-white"
                            : "border border-border bg-surface text-text-tertiary"
                        )}
                      >
                        {opt.isCorrect ? "✓" : letter}
                      </span>
                      <span className={cx("flex-1", !opt.bodyText.trim() && "italic text-text-tertiary")}>
                        {opt.bodyText.trim() || t("authoring.previewEmptyOption", { letter })}
                      </span>
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="mt-4 rounded-xl border border-dashed border-border bg-surface-2/40 p-4 text-center text-caption text-text-tertiary">
                {t("authoring.previewQrocBox")}
              </div>
            )}

            {/* Live Explanation */}
            <div className="mt-5 rounded-xl border border-success/25 bg-success/[0.05] p-3.5">
              <p className="text-caption font-semibold uppercase tracking-wide text-success">
                {t("authoring.explanation")}
              </p>
              {explanation.trim() ? (
                <p className="mt-1.5 whitespace-pre-wrap text-meta leading-relaxed text-text-primary">
                  {explanation}
                </p>
              ) : (
                <p className="mt-1.5 italic text-meta text-text-tertiary">
                  {t("authoring.previewEmptyExplanation")}
                </p>
              )}
            </div>
          </div>
        </div>
      </aside>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/*  Tab 2: Mes Brouillons & Suivi                                             */
/* -------------------------------------------------------------------------- */

function DraftsTrackingTab({
  refreshSignal,
  onEditItem,
  onMutated,
  onCreateNew,
}: {
  refreshSignal: number;
  onEditItem: (type: "question" | "lesson", id: string) => Promise<void>;
  onMutated: () => void;
  onCreateNew: () => void;
}) {
  const { t } = useLanguage();
  const { success, error: toastError } = useToast();

  const [statusFilter, setStatusFilter] = useState<DraftStatusFilter>("submittable");
  const [typeFilter, setTypeFilter] = useState<DraftTypeFilter>("all");
  const [page, setPage] = useState(1);
  const [busyId, setBusyId] = useState<string | null>(null);

  const queryParams = new URLSearchParams({
    page: String(page),
    limit: String(DRAFTS_PAGE_LIMIT),
  });
  if (statusFilter !== "submittable") queryParams.set("status", statusFilter);
  if (typeFilter !== "all") queryParams.set("type", typeFilter);

  const endpoint = `/authoring/me/drafts?${queryParams.toString()}`;
  const { data, error, isLoading, refetch } = useApiResource<DraftsResponse>(endpoint);

  useEffect(() => {
    if (refreshSignal > 0) {
      invalidateApiResourceCache("/authoring/me/drafts");
      refetch();
    }
  }, [refreshSignal, refetch]);

  function statusText(status: string): string {
    switch (status) {
      case "draft":
        return t("authoring.statusDraft");
      case "pending_review":
        return t("authoring.statusPending");
      case "approved":
        return t("authoring.statusApproved");
      case "rejected":
        return t("authoring.statusRejected");
      default:
        return status;
    }
  }

  async function handleQuickSubmit(item: DraftListItem) {
    setBusyId(item.id);
    try {
      await apiFetch(`/authoring/${item.type}/${item.id}/submit`, { method: "POST" });
      success({ title: t("authoring.toastSubmitted") });
      invalidateApiResourceCache("/authoring/me/drafts");
      refetch();
      onMutated();
    } catch (err) {
      toastError({ title: err instanceof ApiError ? err.message : t("auth.genericError") });
    } finally {
      setBusyId(null);
    }
  }

  async function handleOpenEdit(item: DraftListItem) {
    setBusyId(item.id);
    try {
      await onEditItem(item.type, item.id);
    } finally {
      setBusyId(null);
    }
  }

  const items = data?.items ?? [];
  const total = data?.pagination.total ?? 0;

  return (
    <div className="flex flex-col gap-4">
      {/* Filter Bar */}
      <Card className="rounded-2xl p-4 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-1.5">
            {(
              [
                { id: "submittable", label: t("authoring.filterSubmittable") },
                { id: "pending_review", label: t("authoring.filterPending") },
                { id: "approved", label: t("authoring.filterApproved") },
                { id: "rejected", label: t("authoring.filterRejected") },
              ] as const
            ).map((pill) => (
              <button
                key={pill.id}
                type="button"
                onClick={() => {
                  setStatusFilter(pill.id);
                  setPage(1);
                }}
                className={cx(
                  "rounded-full border px-3.5 py-1.5 text-caption font-semibold transition",
                  statusFilter === pill.id
                    ? "border-success bg-success text-white"
                    : "border-border bg-surface-2 text-text-secondary hover:border-border-strong hover:text-text-primary"
                )}
              >
                {pill.label}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-1 rounded-full border border-border bg-surface-2 p-1">
            {(
              [
                { id: "all", label: t("authoring.typeAll") },
                { id: "question", label: t("authoring.typeQuestions") },
                { id: "lesson", label: t("authoring.typeLessons") },
              ] as const
            ).map((pill) => (
              <button
                key={pill.id}
                type="button"
                onClick={() => {
                  setTypeFilter(pill.id);
                  setPage(1);
                }}
                className={cx(
                  "rounded-full px-3 py-1 text-caption font-semibold transition",
                  typeFilter === pill.id
                    ? "bg-surface text-text-primary shadow-sm"
                    : "text-text-secondary hover:text-text-primary"
                )}
              >
                {pill.label}
              </button>
            ))}
          </div>
        </div>
      </Card>

      {isLoading && <LoadingSkeleton className="h-32 w-full rounded-2xl" ariaLabel={t("authoring.loadingItem")} />}
      {error && <ErrorState message={error} />}

      {!isLoading && !error && items.length === 0 && (
        <EmptyState
          title={t("authoring.draftsEmpty")}
          description={t("authoring.draftsEmptyDesc")}
          action={{ label: t("authoring.tabNewQuestion"), onClick: onCreateNew }}
        />
      )}

      {!isLoading && !error && items.length > 0 && (
        <div className="flex flex-col gap-3">
          {items.map((item) => {
            const isEditable = item.status === "draft" || item.status === "rejected";
            const isRowBusy = busyId === item.id;
            return (
              <Card key={`${item.type}-${item.id}`} className="rounded-2xl p-4 shadow-sm transition hover:border-border-strong">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="rounded-md border border-border bg-surface-2 px-2 py-0.5 text-caption font-bold text-text-primary">
                        {item.type === "question" ? item.questionType ?? t("authoring.badgeQuestion") : t("authoring.badgeLesson")}
                      </span>
                      <span className={cx("rounded-full border px-2.5 py-0.5 text-caption font-semibold", statusBadgeStyle(item.status))}>
                        {statusText(item.status)}
                      </span>
                      {(item.moduleName || item.unitName) && (
                        <span className="text-caption text-text-tertiary">
                          {[item.moduleName, item.unitName].filter(Boolean).join(" → ")}
                        </span>
                      )}
                    </div>

                    <p className="mt-2 line-clamp-2 text-body font-medium text-text-primary">
                      {item.title || "—"}
                    </p>

                    <p className="mt-1.5 text-caption text-text-tertiary">
                      {t("authoring.createdOn", { date: new Date(item.createdAt).toLocaleDateString() })}
                      {item.submittedAt
                        ? ` · ${t("authoring.submittedOn", { date: new Date(item.submittedAt).toLocaleDateString() })}`
                        : ""}
                    </p>
                  </div>

                  {isEditable && (
                    <div className="flex shrink-0 flex-wrap items-center gap-2">
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={isRowBusy}
                        onClick={() => handleOpenEdit(item)}
                      >
                        {isRowBusy ? t("authoring.loadingItem") : t("authoring.editAction")}
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        disabled={isRowBusy}
                        onClick={() => handleQuickSubmit(item)}
                      >
                        {t("authoring.submitAction")}
                      </Button>
                    </div>
                  )}
                </div>

                {item.reviewComment && (
                  <div className="mt-3 rounded-xl border border-danger/35 bg-danger/[0.08] px-3.5 py-2.5">
                    <p className="text-caption font-semibold uppercase tracking-wide text-danger">
                      {t("authoring.reviewerFeedback")}
                    </p>
                    <p className="mt-0.5 text-meta text-text-primary">{item.reviewComment}</p>
                  </div>
                )}
              </Card>
            );
          })}

          {total > DRAFTS_PAGE_LIMIT && (
            <PaginationControls
              page={page}
              totalPages={Math.max(1, Math.ceil(total / DRAFTS_PAGE_LIMIT))}
              onPageChange={setPage}
              idPrefix="authoring-drafts"
            />
          )}
        </div>
      )}
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/*  Tab 3: Nouveau Cours (Lesson Studio)                                      */
/* -------------------------------------------------------------------------- */

function LessonStudio({
  isAdmin,
  editingLesson,
  onClearEdit,
  onMutated,
}: {
  isAdmin: boolean;
  editingLesson: AuthoringLessonDetail | null;
  onClearEdit: () => void;
  onMutated: () => void;
}) {
  const { t } = useLanguage();
  const { success, error: toastError } = useToast();

  const [curriculum, setCurriculum] = useState<CurriculumSelection>(EMPTY_CURRICULUM);
  const [keepUnit, setKeepUnit] = useState(true);
  const [title, setTitle] = useState("");
  const [contentTier, setContentTier] = useState<ContentTier>("official");
  const [body, setBody] = useState("");
  const [busyAction, setBusyAction] = useState<"draft" | "submit" | "publish" | null>(null);
  const [formError, setFormError] = useState<string | null>(null);

  const [loadedEditId, setLoadedEditId] = useState<string | null>(null);
  const incomingId = editingLesson?.version.id ?? null;
  if (incomingId !== loadedEditId) {
    setLoadedEditId(incomingId);
    setFormError(null);
    if (editingLesson) {
      setCurriculum({
        facultyId: editingLesson.hierarchy.facultyId,
        yearId: editingLesson.hierarchy.yearId,
        moduleId: editingLesson.hierarchy.moduleId,
        unitId: editingLesson.hierarchy.unitId,
        moduleName: editingLesson.hierarchy.moduleName,
        unitName: editingLesson.hierarchy.unitName,
      });
      setTitle(editingLesson.lesson.title);
      setContentTier(editingLesson.lesson.contentTier === "hamame_plus" ? "hamame_plus" : "official");
      setBody(extractPlainText(editingLesson.version.bodyRichtext));
    }
  }

  const isEditing = Boolean(editingLesson);

  function resetAfterSave() {
    if (!keepUnit) {
      setCurriculum(EMPTY_CURRICULUM);
    }
    setTitle("");
    setBody("");
    setFormError(null);
  }

  async function submitLesson(mode: "draft" | "submit" | "publish") {
    if (!curriculum.unitId) {
      setFormError(t("authoring.selectUnitRequired"));
      return;
    }
    if (!title.trim() || !body.trim()) {
      setFormError(t("authoring.lessonBodyPlaceholder"));
      return;
    }

    setFormError(null);
    setBusyAction(mode);

    const payload: Record<string, unknown> = {
      unitId: curriculum.unitId,
      title: title.trim(),
      contentTier,
      bodyRichtext: { text: body.trim() },
      ...(mode === "publish" && !isEditing ? { publishNow: true } : {}),
    };

    try {
      if (isEditing && editingLesson) {
        await apiFetch<{ lesson: LessonDraft; version: LessonVersionDraft }>(
          `/authoring/lesson/${editingLesson.version.id}`,
          {
            method: "PUT",
            body: JSON.stringify(payload),
          }
        );
        if (mode === "submit") {
          await apiFetch(`/authoring/lesson/${editingLesson.version.id}/submit`, { method: "POST" });
          success({ title: t("authoring.toastResubmitted") });
        } else {
          success({ title: t("authoring.toastUpdated") });
        }
        onClearEdit();
        resetAfterSave();
        onMutated();
      } else {
        const created = await apiFetch<{ lesson: LessonDraft; version: LessonVersionDraft }>("/authoring/lessons", {
          method: "POST",
          body: JSON.stringify(payload),
        });
        if (mode === "submit") {
          await apiFetch(`/authoring/lesson/${created.version.id}/submit`, { method: "POST" });
          success({ title: t("authoring.toastCreatedSubmitted") });
        } else if (mode === "publish") {
          success({ title: t("authoring.toastPublished") });
        } else {
          success({ title: t("authoring.toastDraftSaved") });
        }
        resetAfterSave();
        onMutated();
      }
    } catch (err) {
      const msg = err instanceof ApiError ? err.message : t("auth.genericError");
      setFormError(msg);
      toastError({ title: msg });
    } finally {
      setBusyAction(null);
    }
  }

  return (
    <div className="flex flex-col gap-5">
      {isEditing && editingLesson?.version.reviewComment && (
        <div className="rounded-2xl border border-warning/40 bg-warning/10 p-4">
          <p className="text-caption font-semibold uppercase tracking-wide text-warning">
            {t("authoring.reviewerFeedback")}
          </p>
          <p className="mt-1 text-body text-text-primary">{editingLesson.version.reviewComment}</p>
        </div>
      )}

      <CurriculumUnitPicker
        idPrefix="lesson"
        value={curriculum}
        onChange={setCurriculum}
        keepUnit={keepUnit}
        onKeepUnitChange={setKeepUnit}
        showKeepUnit={!isEditing}
      />

      <Card className="rounded-2xl p-5 shadow-sm">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          <div className="min-w-0 sm:col-span-2">
            <Input
              id="studio-lesson-title"
              label={t("authoring.titleLabel")}
              className="text-base sm:text-meta"
              type="text"
              required
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder={t("authoring.lessonTitlePlaceholder")}
            />
          </div>

          <Select
            id="studio-lesson-tier"
            label={t("authoring.tierLabel")}
            fieldClassName="min-w-0"
            className="text-base sm:text-meta"
            value={contentTier}
            onChange={(e) => setContentTier(e.target.value as ContentTier)}
          >
            <option value="official">{t("authoring.tierOfficial")}</option>
            <option value="hamame_plus">{t("authoring.tierHamamePlus")}</option>
          </Select>
        </div>

        <div className="mt-4">
          <div className="mb-1.5 flex items-center justify-between">
            <label htmlFor="studio-lesson-body" className="text-meta font-semibold text-text-primary">
              {t("authoring.bodyLabel")}
            </label>
            <span className="text-caption text-text-tertiary">
              {t("authoring.charsCount", { n: body.trim().length })}
            </span>
          </div>
          <Textarea
            id="studio-lesson-body"
            rows={10}
            className="text-base sm:text-meta"
            value={body}
            onChange={(e) => setBody(e.target.value)}
            placeholder={t("authoring.lessonBodyPlaceholder")}
          />
        </div>

        {formError && <ErrorState message={formError} className="mt-4" />}

        <div className="mt-5 flex flex-wrap items-center justify-end gap-2.5 border-t border-border pt-4">
          {isEditing ? (
            <>
              <Button
                type="button"
                variant="outline"
                disabled={busyAction !== null}
                onClick={() => submitLesson("draft")}
              >
                {busyAction === "draft" ? t("authoring.saving") : t("authoring.saveChanges")}
              </Button>
              <Button
                type="button"
                disabled={busyAction !== null}
                onClick={() => submitLesson("submit")}
              >
                {busyAction === "submit" ? t("authoring.submitting") : t("authoring.saveAndResubmit")}
              </Button>
            </>
          ) : (
            <>
              <Button
                type="button"
                variant="outline"
                disabled={busyAction !== null}
                onClick={() => submitLesson("draft")}
              >
                {busyAction === "draft" ? t("authoring.saving") : t("authoring.saveDraft")}
              </Button>
              <Button
                type="button"
                disabled={busyAction !== null}
                onClick={() => submitLesson("submit")}
              >
                {busyAction === "submit" ? t("authoring.submitting") : t("authoring.createAndSubmit")}
              </Button>
              {isAdmin && (
                <button
                  type="button"
                  disabled={busyAction !== null}
                  onClick={() => submitLesson("publish")}
                  className="inline-flex items-center gap-1.5 rounded-full bg-success px-5 py-2.5 text-meta font-semibold text-white shadow-sm transition hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <svg viewBox="0 0 20 20" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
                    <path d="M5 10.5l3.5 3.5L15 6.5" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                  {busyAction === "publish" ? t("authoring.publishing") : t("authoring.publishNow")}
                </button>
              )}
            </>
          )}
        </div>
      </Card>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/*  Tab 4: Mes Paiements (Instructor Only)                                    */
/* -------------------------------------------------------------------------- */

function PayoutsStudioCard() {
  const { t } = useLanguage();
  const { success, error: toastError } = useToast();
  const { data, error: loadError, isLoading, refetch } = useApiResource<{ requests: PayoutRow[] }>("/payouts/mine");
  const rows = data?.requests ?? null;

  const [amount, setAmount] = useState("");
  const [note, setNote] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  function payoutStatusLabel(status: string): string {
    switch (status) {
      case "pending":
        return t("pay.statusPending");
      case "approved":
        return t("pay.statusApproved");
      case "rejected":
        return t("pay.statusRejected");
      case "paid":
        return t("pay.statusPaid");
      default:
        return status;
    }
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setIsSubmitting(true);
    setActionError(null);
    try {
      await apiFetch("/payouts", {
        method: "POST",
        body: JSON.stringify({
          amountDzd: Number(amount),
          method: "manual",
          note: note.trim() ? note.trim() : null,
        }),
      });
      success({ title: t("pay.submitted") });
      setAmount("");
      setNote("");
      invalidateApiResourceCache("/payouts/mine");
      refetch();
    } catch (err) {
      const code = err instanceof ApiError ? err.code : null;
      const msg = code === "PENDING_EXISTS" ? t("pay.pendingExists") : err instanceof ApiError ? err.message : t("auth.genericError");
      setActionError(msg);
      toastError({ title: msg });
    } finally {
      setIsSubmitting(false);
    }
  }

  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
      <Card className="rounded-2xl p-5 shadow-sm lg:col-span-7">
        <h3 className="font-display text-h3 font-semibold text-text-primary">{t("pay.ledger")}</h3>
        <p className="mt-1 text-caption text-text-tertiary">{t("pay.desc")}</p>

        {isLoading && <LoadingSkeleton className="mt-4 h-28 w-full rounded-xl" ariaLabel={t("billing.loading")} />}
        {loadError && <ErrorState message={loadError} className="mt-4" />}

        {rows !== null && rows.length === 0 && (
          <div className="mt-4 rounded-xl border border-border bg-surface-2 px-4 py-4">
            <p className="text-body font-medium text-text-primary">{t("pay.empty")}</p>
            <p className="mt-1 text-caption text-text-secondary">{t("pay.emptyDesc")}</p>
          </div>
        )}

        {rows !== null && rows.length > 0 && (
          <ul className="mt-4 flex flex-col gap-2.5">
            {rows.map((row) => (
              <li key={row.id} className="rounded-xl border border-border bg-surface-2/60 px-4 py-3">
                <div className="flex items-baseline justify-between gap-2">
                  <p className="text-body font-semibold text-text-primary">
                    {row.amountDzd.toLocaleString("fr-DZ")} DZD
                  </p>
                  <span className="rounded-full border border-border bg-surface px-2.5 py-0.5 text-caption font-medium text-text-secondary">
                    {payoutStatusLabel(row.status)}
                  </span>
                </div>
                <p className="mt-1 text-caption text-text-tertiary">
                  {new Date(row.createdAt).toLocaleDateString()}
                  {row.decisionNote ? ` · ${row.decisionNote}` : ""}
                </p>
              </li>
            ))}
          </ul>
        )}
      </Card>

      <Card className="rounded-2xl p-5 shadow-sm lg:col-span-5">
        <h3 className="font-display text-h3 font-semibold text-text-primary">{t("pay.new")}</h3>
        <form className="mt-3 flex flex-col gap-3" onSubmit={handleSubmit}>
          <Input
            id="payout-amount"
            label={t("pay.amount")}
            className="text-base sm:text-meta"
            type="number"
            min="500"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
          />
          <Textarea
            id="payout-note"
            label={t("pay.note")}
            className="text-base sm:text-meta"
            rows={3}
            value={note}
            onChange={(e) => setNote(e.target.value)}
          />
          {actionError && <ErrorState message={actionError} />}
          <Button type="submit" width="full" disabled={isSubmitting || !amount}>
            {isSubmitting ? t("billing.loading") : t("pay.submit")}
          </Button>
        </form>
      </Card>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/*  Main Page: Medical Content Studio                                         */
/* -------------------------------------------------------------------------- */

export default function AuthoringPage() {
  const { user, isHydrated, handleLogout } = useAuthedPage();
  const { t } = useLanguage();
  const { error: toastError } = useToast();
  const canFetch = isHydrated && !!user;

  const {
    data: stats,
    error: statsError,
    errorCode: statsErrorCode,
    isLoading: statsLoading,
    refetch: refetchStats,
  } = useApiResource<ContributorStats>(canFetch ? "/authoring/me/stats" : null);

  const [activeTab, setActiveTab] = useState<StudioTab>("question");
  const [editingQuestion, setEditingQuestion] = useState<AuthoringQuestionDetail | null>(null);
  const [editingLesson, setEditingLesson] = useState<AuthoringLessonDetail | null>(null);
  const [draftsRefreshSignal, setDraftsRefreshSignal] = useState(0);

  const canAuthor =
    !!user &&
    (user.roles.includes("instructor") ||
      user.roles.includes("content_author") ||
      user.roles.includes("academic_reviewer") ||
      user.roles.includes("admin") ||
      user.roles.includes("super_admin"));

  const isAdmin = !!user && (user.roles.includes("admin") || user.roles.includes("super_admin"));
  const isInstructor = !!user && user.roles.includes("instructor");

  const handleMutated = useCallback(() => {
    invalidateApiResourceCache("/authoring/me/stats");
    refetchStats();
    setDraftsRefreshSignal((n) => n + 1);
  }, [refetchStats]);

  const handleEditItem = useCallback(
    async (type: "question" | "lesson", id: string) => {
      try {
        if (type === "question") {
          const res = await apiFetch<{ question: AuthoringQuestionDetail }>(`/authoring/question/${id}`);
          setEditingQuestion(res.question);
          setActiveTab("question");
        } else {
          const res = await apiFetch<AuthoringLessonDetail>(`/authoring/lesson/${id}`);
          setEditingLesson(res);
          setActiveTab("lesson");
        }
      } catch (err) {
        toastError({ title: err instanceof ApiError ? err.message : t("auth.genericError") });
      }
    },
    [t, toastError]
  );

  if (!canAuthor || statsErrorCode === "FORBIDDEN") {
    return (
      <PageShell
        user={user}
        isHydrated={isHydrated}
        onLogout={handleLogout}
        width="narrow"
        title={t("authoring.studioTitle")}
        loadingLabel={t("billing.loading")}
      >
        <Card className="mt-section-gap rounded-2xl">
          <p className="text-body text-text-secondary">{t("authoring.deniedDesc")}</p>
          <ButtonLink href="/dashboard" width="full" className="mt-4">
            {t("authoring.backDashboard")}
          </ButtonLink>
        </Card>
      </PageShell>
    );
  }

  const submittableCount = stats
    ? stats.questions.draft + stats.questions.rejected + stats.lessons.draft + stats.lessons.rejected
    : 0;

  const statBuckets = stats
    ? [
        {
          key: "draft" as const,
          label: t("authoring.statDrafts"),
          q: stats.questions.draft,
          l: stats.lessons.draft,
          tone: "text-text-primary",
        },
        {
          key: "pending_review" as const,
          label: t("authoring.statPending"),
          q: stats.questions.pending_review,
          l: stats.lessons.pending_review,
          tone: "text-warning",
        },
        {
          key: "approved" as const,
          label: t("authoring.statApproved"),
          q: stats.questions.approved,
          l: stats.lessons.approved,
          tone: "text-success",
        },
        {
          key: "rejected" as const,
          label: t("authoring.statRejected"),
          q: stats.questions.rejected,
          l: stats.lessons.rejected,
          tone: "text-danger",
        },
      ]
    : null;

  return (
    <PageShell
      user={user}
      isHydrated={isHydrated}
      onLogout={handleLogout}
      width="wide"
      loadingLabel={t("billing.loading")}
    >
      {/* 1. Studio Hero Header & Live Stats Ribbon */}
      <section className="rounded-2xl border border-border bg-gradient-to-br from-success/[0.09] via-accent-suivi/[0.04] to-transparent p-5 shadow-sm sm:p-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex items-start gap-3.5">
            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-success/25 bg-success/15 text-success">
              <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="1.9" aria-hidden>
                <path d="M12 20h9" strokeLinecap="round" />
                <path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </div>
            <div className="min-w-0">
              <h1 className="font-display text-h2 font-bold tracking-tight text-text-primary sm:text-h1">
                {t("authoring.studioTitle")}
              </h1>
              <p className="mt-1 text-meta text-text-secondary">{t("authoring.studioSubtitle")}</p>
            </div>
          </div>

          <ButtonLink href="/review" variant="outline" size="sm">
            {t("authoring.reviewQueueLink")}
          </ButtonLink>
        </div>

        {/* Live Stats Strip */}
        <div className="mt-5">
          {statsLoading && <LoadingSkeleton className="h-16 w-full rounded-xl" ariaLabel={t("authoring.statsLoading")} />}
          {statsError && <ErrorState message={statsError} />}
          {statBuckets && (
            <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
              {statBuckets.map((bucket) => (
                <div
                  key={bucket.key}
                  className="rounded-xl border border-border/80 bg-surface/85 px-3.5 py-2.5 backdrop-blur-sm"
                >
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="text-caption font-medium text-text-secondary">{bucket.label}</span>
                    <span className={cx("font-display text-h3 font-bold", bucket.tone)}>{bucket.q + bucket.l}</span>
                  </div>
                  <p className="mt-0.5 text-caption text-text-tertiary">
                    {t("authoring.typeQuestions")}: {bucket.q} · {t("authoring.typeLessons")}: {bucket.l}
                  </p>
                </div>
              ))}
            </div>
          )}
        </div>
      </section>

      {/* 2. Segmented Studio Tabs */}
      <nav
        aria-label={t("authoring.studioTitle")}
        className="mt-6 flex min-w-0 flex-wrap items-center justify-between gap-3"
      >
        <div className="flex max-w-full items-center gap-1.5 overflow-x-auto rounded-2xl border border-border bg-surface-2/80 p-1.5">
          <button
            type="button"
            onClick={() => setActiveTab("question")}
            className={cx(
              "inline-flex shrink-0 items-center gap-2 whitespace-nowrap rounded-xl px-4 py-2 text-meta font-semibold transition",
              activeTab === "question"
                ? "bg-surface text-text-primary shadow-sm"
                : "text-text-secondary hover:text-text-primary"
            )}
          >
            <span>{editingQuestion ? t("authoring.tabEditQuestion") : t("authoring.tabNewQuestion")}</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab("drafts")}
            className={cx(
              "inline-flex shrink-0 items-center gap-2 whitespace-nowrap rounded-xl px-4 py-2 text-meta font-semibold transition",
              activeTab === "drafts"
                ? "bg-surface text-text-primary shadow-sm"
                : "text-text-secondary hover:text-text-primary"
            )}
          >
            <span>{t("authoring.tabMyDrafts")}</span>
            {submittableCount > 0 && (
              <span className="rounded-full bg-success px-2 py-0.5 text-caption font-bold text-white">
                {submittableCount}
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={() => setActiveTab("lesson")}
            className={cx(
              "inline-flex shrink-0 items-center gap-2 whitespace-nowrap rounded-xl px-4 py-2 text-meta font-semibold transition",
              activeTab === "lesson"
                ? "bg-surface text-text-primary shadow-sm"
                : "text-text-secondary hover:text-text-primary"
            )}
          >
            <span>{editingLesson ? t("authoring.tabEditLesson") : t("authoring.tabNewLesson")}</span>
          </button>

          {isInstructor && (
            <button
              type="button"
              onClick={() => setActiveTab("payouts")}
              className={cx(
                "inline-flex shrink-0 items-center gap-2 whitespace-nowrap rounded-xl px-4 py-2 text-meta font-semibold transition",
                activeTab === "payouts"
                  ? "bg-surface text-text-primary shadow-sm"
                  : "text-text-secondary hover:text-text-primary"
              )}
            >
              <span>{t("authoring.tabPayouts")}</span>
            </button>
          )}
        </div>

        {/* Cancel Editing Pill */}
        {activeTab === "question" && editingQuestion && (
          <button
            type="button"
            onClick={() => setEditingQuestion(null)}
            className="inline-flex items-center gap-1.5 rounded-full border border-danger/35 bg-danger/10 px-3.5 py-1.5 text-caption font-semibold text-danger transition hover:bg-danger/20"
          >
            × {t("authoring.cancelEdit")}
          </button>
        )}
        {activeTab === "lesson" && editingLesson && (
          <button
            type="button"
            onClick={() => setEditingLesson(null)}
            className="inline-flex items-center gap-1.5 rounded-full border border-danger/35 bg-danger/10 px-3.5 py-1.5 text-caption font-semibold text-danger transition hover:bg-danger/20"
          >
            × {t("authoring.cancelEdit")}
          </button>
        )}
      </nav>

      {/* 3. Active Studio Tab Content */}
      <section className="mt-5">
        {activeTab === "question" && (
          <QuestionStudio
            isAdmin={isAdmin}
            editingQuestion={editingQuestion}
            onClearEdit={() => setEditingQuestion(null)}
            onMutated={handleMutated}
          />
        )}

        {activeTab === "drafts" && (
          <DraftsTrackingTab
            refreshSignal={draftsRefreshSignal}
            onEditItem={handleEditItem}
            onMutated={handleMutated}
            onCreateNew={() => setActiveTab("question")}
          />
        )}

        {activeTab === "lesson" && (
          <LessonStudio
            isAdmin={isAdmin}
            editingLesson={editingLesson}
            onClearEdit={() => setEditingLesson(null)}
            onMutated={handleMutated}
          />
        )}

        {activeTab === "payouts" && isInstructor && <PayoutsStudioCard />}
      </section>
    </PageShell>
  );
}
