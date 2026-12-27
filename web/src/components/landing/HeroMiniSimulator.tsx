"use client";

import { useState } from "react";
import { useLanguage } from "@/context/LanguageContext";
import type { UiLanguage } from "@/lib/i18n";
import { cx } from "@/lib/cx";
import { ButtonLink, Card } from "@/components";

export type MiniSimTrack = "externat" | "residanat" | "annales";
type AskTab = "mnemonic" | "trap" | "summary";

interface MiniSimQuestion {
  track: MiniSimTrack;
  meta: Record<UiLanguage, string>;
  stem: Record<UiLanguage, string>;
  options: readonly {
    id: string;
    label: Record<UiLanguage, string>;
    isCorrect: boolean;
  }[];
  explanation: Record<UiLanguage, string>;
  askTips: Record<AskTab, Record<UiLanguage, string>>;
}

const TRACK_ORDER: readonly MiniSimTrack[] = ["externat", "residanat", "annales"];

const MINI_SIM_QUESTIONS: readonly MiniSimQuestion[] = [
  {
    track: "externat",
    meta: {
      fr: "Cardiologie · 4e année · QCS",
      en: "Cardiology · Year 4 · Single Choice",
    },
    stem: {
      fr: "Un patient de 58 ans consulte pour une douleur thoracique rétrosternale constrictive irradiant vers le bras gauche depuis 45 min. L'ECG montre un sus-décalage persistant du ST en V1–V4. Quel est le diagnostic le plus probable ?",
      en: "A 58-year-old man presents with crushing retrosternal chest pain radiating to the left arm for 45 minutes. ECG shows persistent ST-segment elevation in V1–V4. What is the most likely diagnosis?",
    },
    options: [
      {
        id: "A",
        label: { fr: "Péricardite aiguë virale", en: "Acute viral pericarditis" },
        isCorrect: false,
      },
      {
        id: "B",
        label: {
          fr: "Syndrome coronarien aigu ST+ (SCA ST+) antérieur",
          en: "Anterior ST-elevation myocardial infarction (STEMI)",
        },
        isCorrect: true,
      },
      {
        id: "C",
        label: { fr: "Embolie pulmonaire massive", en: "Massive pulmonary embolism" },
        isCorrect: false,
      },
      {
        id: "D",
        label: { fr: "Angor stable d'effort", en: "Stable exertional angina" },
        isCorrect: false,
      },
    ],
    explanation: {
      fr: "Un sus-décalage persistant du ST localisé dans le territoire antérieur (V1–V4) associé à une douleur angineuse prolongée (> 20 min) définit un SCA ST+ antérieur, imposant une reperfusion urgente.",
      en: "Persistent ST elevation localized to the anterior territory (V1–V4) with prolonged anginal pain (> 20 min) defines an anterior STEMI requiring urgent reperfusion.",
    },
    askTips: {
      mnemonic: {
        fr: "V1–V4 = IVA (artère Interventriculaire Antérieure) → « 1 à 4, c'est l'avant du cœur ».",
        en: "V1–V4 = LAD (Left Anterior Descending) → \"1 to 4 is the anterior wall.\"",
      },
      trap: {
        fr: "Ne pas confondre avec une péricardite aiguë : le sus-décalage y est diffus, concave vers le haut, sans miroir.",
        en: "Don't confuse with acute pericarditis: ST elevation is diffuse and concave upward without reciprocal changes.",
      },
      summary: {
        fr: "Douleur > 20 min + ST+ localisé V1–V4 = SCA ST+ antérieur → angioplastie primaire ou thrombolyse.",
        en: "Pain > 20 min + localized ST+ in V1–V4 = Anterior STEMI → immediate primary PCI or fibrinolysis.",
      },
    },
  },
  {
    track: "residanat",
    meta: {
      fr: "Pneumologie · Résidanat · QCS",
      en: "Pulmonology · Résidanat · Single Choice",
    },
    stem: {
      fr: "Devant une suspicion d'embolie pulmonaire à probabilité clinique intermédiaire chez un patient hémodynamiquement stable, quel examen de première intention demander ?",
      en: "In a hemodynamically stable patient with suspected pulmonary embolism and intermediate clinical probability, what is the first-line test?",
    },
    options: [
      {
        id: "A",
        label: { fr: "Angioscanner thoracique d'emblée", en: "Immediate CT pulmonary angiography" },
        isCorrect: false,
      },
      {
        id: "B",
        label: { fr: "Dosage des D-dimères par méthode ELISA", en: "High-sensitivity ELISA D-dimer assay" },
        isCorrect: true,
      },
      {
        id: "C",
        label: {
          fr: "Radiographie thoracique seule pour exclure l'EP",
          en: "Chest X-ray alone to rule out PE",
        },
        isCorrect: false,
      },
      {
        id: "D",
        label: { fr: "Échocardiographie transthoracique", en: "Transthoracic echocardiography" },
        isCorrect: false,
      },
    ],
    explanation: {
      fr: "En probabilité clinique faible ou intermédiaire (scores de Wells / Genève), les D-dimères ELISA (VPN > 99 %) sont demandés en 1re intention : négatifs, ils excluent l'embolie pulmonaire sans irradiation.",
      en: "With low or intermediate pretest probability (Wells / Geneva score), ELISA D-dimer (NPV > 99%) is first-line: a negative result safely rules out pulmonary embolism.",
    },
    askTips: {
      mnemonic: {
        fr: "Probabilité Faible/Intermédiaire → D-dimères d'abord (« F.I.D »). Forte probabilité → Angioscanner direct.",
        en: "Low/Intermediate → D-dimer first. High probability → straight to CTPA (skip D-dimer).",
      },
      trap: {
        fr: "Une radiographie thoracique normale n'élimine JAMAIS une embolie pulmonaire ; elle sert surtout à écarter un diagnostic différentiel.",
        en: "A normal chest X-ray NEVER rules out PE; it only helps exclude alternative diagnoses like pneumothorax.",
      },
      summary: {
        fr: "EP stable + probabilité intermédiaire → D-dimères ELISA en 1er ; si positifs → angioscanner thoracique.",
        en: "Stable PE + intermediate probability → ELISA D-dimer first; if positive → CT pulmonary angiography.",
      },
    },
  },
  {
    track: "annales",
    meta: {
      fr: "Annales Officielles · Endocrinologie / Réa · QCS",
      en: "Official Past Papers · Endocrinology / ICU · Single Choice",
    },
    stem: {
      fr: "Un patient insuffisant rénal présente une kaliémie à 7,1 mmol/L avec des ondes T amples, pointues et symétriques à l'ECG. Quelle mesure thérapeutique administrer en toute première urgence ?",
      en: "A patient with renal failure has serum potassium of 7.1 mmol/L and tall, peaked T waves on ECG. What is the immediate first-line emergency intervention?",
    },
    options: [
      {
        id: "A",
        label: { fr: "Résine échangeuse d'ions (Kayexalate) per os", en: "Oral sodium polystyrene sulfonate" },
        isCorrect: false,
      },
      {
        id: "B",
        label: { fr: "Gluconate de calcium 10 % en IV lente", en: "IV 10% calcium gluconate" },
        isCorrect: true,
      },
      {
        id: "C",
        label: { fr: "Furosémide seul en comprimé", en: "Oral furosemide alone" },
        isCorrect: false,
      },
      {
        id: "D",
        label: { fr: "Restriction potassique alimentaire seule", en: "Dietary potassium restriction alone" },
        isCorrect: false,
      },
    ],
    explanation: {
      fr: "Dès qu'il existe des signes ECG d'hyperkaliémie menaçante, le gluconate de calcium IV stabilise la membrane myocardique en 1–3 minutes et prévient l'arrêt cardiaque, avant les mesures hypokaliémiantes.",
      en: "Whenever ECG changes of severe hyperkalemia appear, IV calcium gluconate stabilizes the cardiac membrane within 1–3 minutes to prevent arrhythmia, before potassium-lowering agents.",
    },
    askTips: {
      mnemonic: {
        fr: "« C-I-G-A » : Calcium (protège le cœur) → Insuline-Glucose (fait entrer K+) → Alcalinisant / Salbutamol → Épuration.",
        en: "\"C BIG K\": Calcium first (membrane) → Bicarbonate/Beta-agonist + Insulin-Glucose (shift) → Kayexalate/Dialysis (remove).",
      },
      trap: {
        fr: "Le gluconate de calcium NE baisse PAS la kaliémie sérique : il protège le myocarde immédiatement en attendant l'insuline-glucose.",
        en: "Calcium gluconate does NOT lower serum potassium — it buys time by protecting the myocardium immediately.",
      },
      summary: {
        fr: "Hyperkaliémie + signes ECG = Gluconate de calcium IV en 1re seconde, puis insuline + G10 %.",
        en: "Hyperkalemia + ECG changes = IV calcium gluconate immediately, followed by insulin + dextrose.",
      },
    },
  },
];

export function HeroMiniSimulator() {
  const { lang, t } = useLanguage();
  const [questionIndex, setQuestionIndex] = useState(0);
  const [answersByIndex, setAnswersByIndex] = useState<Record<number, string>>({});
  const [eliminatedByIndex, setEliminatedByIndex] = useState<Record<number, string[]>>({});
  const [askOpen, setAskOpen] = useState(false);
  const [askTab, setAskTab] = useState<AskTab>("mnemonic");

  const activeQuestion = MINI_SIM_QUESTIONS[questionIndex]!;
  const selectedOption = answersByIndex[questionIndex] ?? null;
  const eliminatedIds = eliminatedByIndex[questionIndex] ?? [];
  const chosenObj = selectedOption
    ? activeQuestion.options.find((opt) => opt.id === selectedOption) ?? null
    : null;

  const correctStreak = MINI_SIM_QUESTIONS.reduce((acc, q, idx) => {
    const picked = answersByIndex[idx];
    if (!picked) return acc;
    const ok = q.options.some((o) => o.id === picked && o.isCorrect);
    return ok ? acc + 1 : acc;
  }, 0);

  function goToIndex(nextIdx: number) {
    setQuestionIndex(nextIdx);
    setAskOpen(false);
    setAskTab("mnemonic");
  }

  function handleSelectOption(optId: string) {
    setAnswersByIndex((prev) => ({ ...prev, [questionIndex]: optId }));
  }

  function handleToggleEliminate(optId: string) {
    if (selectedOption !== null) return;
    setEliminatedByIndex((prev) => {
      const current = prev[questionIndex] ?? [];
      const next = current.includes(optId)
        ? current.filter((id) => id !== optId)
        : [...current, optId];
      return { ...prev, [questionIndex]: next };
    });
  }

  const nextIndex = (questionIndex + 1) % MINI_SIM_QUESTIONS.length;
  const trackLabel = (track: MiniSimTrack) => {
    if (track === "externat") return t("landing.trackExternatShort");
    if (track === "residanat") return t("landing.trackResidanatShort");
    return t("landing.trackAnnalesShort");
  };

  return (
    <Card className="relative overflow-hidden border-border-strong border-t-[3px] border-t-accent-primary bg-surface-1/95 p-card-padding shadow-card-lg">
      {/* Top row: label + progress + streak */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="text-caption font-semibold uppercase tracking-wide text-accent-soft">
            {t("landing.miniQcmLabel")}
          </span>
          <span className="rounded-pill bg-surface-2 px-2 py-0.5 text-[11px] font-bold tabular-nums text-text-secondary">
            {t("landing.miniQcmProgress", {
              current: questionIndex + 1,
              total: MINI_SIM_QUESTIONS.length,
            })}
          </span>
        </div>

        {correctStreak > 0 ? (
          <span
            aria-live="polite"
            className="inline-flex items-center gap-1 rounded-pill border border-warning/40 bg-warning/15 px-2.5 py-0.5 text-caption font-bold tabular-nums text-warning"
          >
            <span aria-hidden>🔥</span>
            <span>{t("landing.miniQcmStreak", { count: correctStreak })}</span>
          </span>
        ) : null}
      </div>

      {/* 3-track switcher pills */}
      <div
        role="tablist"
        aria-label={t("landing.miniQcmTrackAria")}
        className="mt-2.5 grid grid-cols-3 gap-1 rounded-pill border border-border bg-surface-2 p-0.5"
      >
        {TRACK_ORDER.map((track, idx) => {
          const active = questionIndex === idx;
          return (
            <button
              key={track}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => goToIndex(idx)}
              className={cx(
                "truncate rounded-pill px-2 py-1.5 text-caption font-semibold transition duration-200 ease-standard motion-reduce:transition-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring",
                active
                  ? "bg-accent-primary text-on-accent shadow-card"
                  : "text-text-secondary hover:text-text-primary"
              )}
            >
              {trackLabel(track)}
            </button>
          );
        })}
      </div>

      <p className="mt-3 text-caption font-medium text-text-tertiary">
        {activeQuestion.meta[lang]}
      </p>
      <p className="mt-1.5 text-sm font-medium leading-relaxed text-text-primary">
        {activeQuestion.stem[lang]}
      </p>

      {/* Options with real strike-through elimination */}
      <div className="mt-3.5 flex flex-col gap-2">
        {activeQuestion.options.map((opt) => {
          const isPicked = selectedOption === opt.id;
          const answered = selectedOption !== null;
          const isEliminated = !answered && eliminatedIds.includes(opt.id);
          const showCorrect = answered && opt.isCorrect;
          const showWrong = answered && isPicked && !opt.isCorrect;
          return (
            <div key={opt.id} className="flex items-stretch gap-1.5">
              <button
                type="button"
                onClick={() => handleSelectOption(opt.id)}
                aria-pressed={isPicked}
                className={cx(
                  "flex min-h-touch-target min-w-0 flex-1 items-start gap-2.5 rounded-input border px-3 py-2 text-left text-meta transition duration-200 ease-standard motion-reduce:transition-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring",
                  showCorrect
                    ? "border-success bg-success/15 text-text-primary"
                    : showWrong
                      ? "border-danger bg-danger/15 text-text-primary"
                      : isEliminated
                        ? "border-border/70 bg-surface-2/30 text-text-tertiary line-through opacity-70"
                        : answered
                          ? "border-border bg-surface-2/40 text-text-secondary"
                          : "border-border bg-surface-2/70 text-text-primary hover:border-border-strong hover:bg-surface-3"
                )}
              >
                <span
                  className={cx(
                    "mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full text-caption font-bold",
                    showCorrect
                      ? "bg-success text-on-accent"
                      : showWrong
                        ? "bg-danger text-on-accent"
                        : "bg-surface-3 text-text-secondary"
                  )}
                >
                  {opt.id}
                </span>
                <span className="flex-1 leading-snug">{opt.label[lang]}</span>
              </button>

              {!answered ? (
                <button
                  type="button"
                  onClick={() => handleToggleEliminate(opt.id)}
                  aria-pressed={isEliminated}
                  aria-label={
                    isEliminated
                      ? t("landing.miniQcmRestore", { id: opt.id })
                      : t("landing.miniQcmEliminate", { id: opt.id })
                  }
                  title={
                    isEliminated
                      ? t("landing.miniQcmRestore", { id: opt.id })
                      : t("landing.miniQcmEliminate", { id: opt.id })
                  }
                  className={cx(
                    "inline-flex min-h-touch-target w-9 shrink-0 items-center justify-center rounded-input border text-caption font-bold transition duration-150 ease-standard motion-reduce:transition-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring",
                    isEliminated
                      ? "border-accent-primary/40 bg-accent-primary/15 text-accent-soft"
                      : "border-border bg-surface-2/50 text-text-tertiary hover:border-border-strong hover:bg-surface-3 hover:text-text-primary"
                  )}
                >
                  <span aria-hidden>✕</span>
                </button>
              ) : null}
            </div>
          );
        })}
      </div>

      {/* Explanation + Interactive AskHamame AI Preview */}
      {chosenObj ? (
        <div
          role="status"
          className={cx(
            "mt-3.5 rounded-panel border p-3 text-meta",
            chosenObj.isCorrect
              ? "border-success/40 bg-success/10"
              : "border-danger/40 bg-danger/10"
          )}
        >
          <p
            className={cx(
              "font-semibold",
              chosenObj.isCorrect ? "text-success" : "text-danger"
            )}
          >
            {chosenObj.isCorrect ? t("landing.miniQcmCorrect") : t("landing.miniQcmWrong")}
          </p>
          <p className="mt-1 text-caption leading-relaxed text-text-secondary">
            {activeQuestion.explanation[lang]}
          </p>

          {/* AskHamame expandable preview */}
          <div className="mt-3 border-t border-border/60 pt-2.5">
            <button
              type="button"
              aria-expanded={askOpen}
              onClick={() => setAskOpen((prev) => !prev)}
              className="inline-flex items-center gap-1.5 rounded-pill border border-accent-secondary/40 bg-accent-secondary/15 px-3 py-1 text-caption font-semibold text-accent-soft transition hover:bg-accent-secondary/20 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
            >
              <span>{t("landing.miniQcmAskBtn")}</span>
              <span aria-hidden className="text-[11px]">
                {askOpen ? "▴" : "▾"}
              </span>
            </button>

            {askOpen ? (
              <div className="mt-2.5 rounded-input border border-border bg-surface-1 p-2.5">
                <div className="flex flex-wrap gap-1.5" role="tablist" aria-label="AskHamame">
                  {(
                    [
                      ["mnemonic", "landing.miniQcmAskTabMnemonic"],
                      ["trap", "landing.miniQcmAskTabTrap"],
                      ["summary", "landing.miniQcmAskTabSummary"],
                    ] as const
                  ).map(([tabKey, labelKey]) => {
                    const active = askTab === tabKey;
                    return (
                      <button
                        key={tabKey}
                        type="button"
                        role="tab"
                        aria-selected={active}
                        onClick={() => setAskTab(tabKey)}
                        className={cx(
                          "rounded-pill border px-2.5 py-1 text-[11px] font-semibold transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring",
                          active
                            ? "border-accent-primary bg-accent-primary text-on-accent"
                            : "border-border bg-surface-2 text-text-secondary hover:text-text-primary"
                        )}
                      >
                        {t(labelKey)}
                      </button>
                    );
                  })}
                </div>
                <p className="mt-2 text-caption leading-relaxed text-text-primary">
                  {activeQuestion.askTips[askTab][lang]}
                </p>
              </div>
            ) : null}
          </div>

          <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
            <ButtonLink href="/register" size="sm">
              {t("landing.miniQcmCta")} →
            </ButtonLink>
            <button
              type="button"
              onClick={() => goToIndex(nextIndex)}
              className="inline-flex min-h-touch-target items-center text-caption font-semibold text-accent-soft transition hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
            >
              {t("landing.miniQcmNext")} →
            </button>
          </div>
        </div>
      ) : (
        <p className="mt-3 text-caption text-text-tertiary">
          {t("landing.miniQcmHint")}
        </p>
      )}
    </Card>
  );
}
