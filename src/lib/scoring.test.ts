import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  computeSessionScore,
  computeTwoSystemScores,
  gradeAnswer,
  type ScorableQuestion,
  type TwoSystemScorableQuestion,
} from "./scoring";

describe("gradeAnswer", () => {
  const multiple = [
    { id: "a", isCorrect: true },
    { id: "b", isCorrect: false },
    { id: "c", isCorrect: true },
  ];
  const single = multiple.slice(0, 2);

  it("QCM requires the complete set, regardless of order; partial and extra choices are wrong", () => {
    assert.equal(gradeAnswer("QCM", multiple, ["c", "a"]), true);
    for (const ids of [["a"], ["a", "b", "c"], ["a", "a"], ["a", "unknown"], []]) {
      assert.equal(gradeAnswer("QCM", multiple, ids), false);
    }
    assert.equal(gradeAnswer("QCM", [], []), false);
    assert.equal(gradeAnswer("QCM", single, ["a"]), true);
  });

  it("QCS requires one selection and a single correct key", () => {
    assert.equal(gradeAnswer("QCS", single, ["a"]), true);
    assert.equal(gradeAnswer("QCS", single, ["b"]), false);
    assert.equal(gradeAnswer("QCS", single, ["a", "b"]), false);
    assert.equal(gradeAnswer("QCS", multiple, ["a", "c"]), false);
    assert.equal(gradeAnswer("QCS", single, []), false);
  });

  it("does not auto-grade free text or clinical cases", () => {
    assert.equal(gradeAnswer("QROC", [], []), null);
    assert.equal(gradeAnswer("CLINICAL_CASE", single, ["a"]), null);
  });
});

let n = 0;
function qcm(correct: boolean | null): ScorableQuestion {
  n += 1;
  return { question: { id: `q${n}`, type: "QCM" }, attempts: [{ isCorrect: correct }] };
}

function typed(type: string, correct: boolean | null, hasAttempts = true): ScorableQuestion {
  n += 1;
  return { question: { id: `q${n}`, type }, attempts: hasAttempts ? [{ isCorrect: correct }] : [] };
}

describe("computeSessionScore", () => {
  it("all correct scores 100", () => {
    assert.equal(computeSessionScore([qcm(true), qcm(true)]), 100);
  });

  it("all wrong scores 0", () => {
    assert.equal(computeSessionScore([qcm(false), qcm(false)]), 0);
  });

  it("unanswered gradable questions count as wrong", () => {
    assert.equal(computeSessionScore([qcm(true), typed("QCM", null, false)]), 50);
  });

  it("counts only the newest attempt, including partially answered sessions", () => {
    const latestWrong = qcm(false);
    latestWrong.attempts.push({ isCorrect: true });
    const latestCorrect = typed("QCS", true);
    latestCorrect.attempts.push({ isCorrect: false });
    assert.equal(computeSessionScore([latestCorrect, latestWrong, typed("QCS", null, false), qcm(true)]), 50);
  });

  it("non-gradable types are excluded from both sides", () => {
    const rows: ScorableQuestion[] = [
      qcm(true),
      typed("QROC", null, false),
      typed("CLINICAL_CASE", null),
    ];
    assert.equal(computeSessionScore(rows), 100);
  });

  it("no gradable questions yields null, not 0", () => {
    assert.equal(computeSessionScore([typed("QROC", null, false)]), null);
    assert.equal(computeSessionScore([]), null);
  });

  it("keeps today's float division (no rounding)", () => {
    assert.equal(computeSessionScore([qcm(true), qcm(false), qcm(false)]), (1 / 3) * 100);
  });

  it("explicit exam mode counts unanswered gradable questions as wrong", () => {
    const rows: ScorableQuestion[] = [
      qcm(true),
      qcm(true),
      qcm(false),
      ...Array.from({ length: 37 }, () => typed("QCM", null, false)),
    ];
    assert.equal(computeSessionScore(rows, { mode: "exam" }), (2 / 40) * 100);
  });

  it("practice mode scores over answered gradable questions only", () => {
    const rows: ScorableQuestion[] = [
      qcm(true),
      qcm(true),
      qcm(false),
      ...Array.from({ length: 37 }, () => typed("QCM", null, false)),
    ];
    assert.equal(computeSessionScore(rows, { mode: "practice" }), (2 / 3) * 100);
  });

  it("practice mode returns null when 0 gradable questions are answered", () => {
    const rows: ScorableQuestion[] = [
      typed("QCM", null, false),
      typed("QCS", null, false),
      typed("QROC", null, true),
    ];
    assert.equal(computeSessionScore(rows, { mode: "practice" }), null);
    assert.equal(computeSessionScore([], { mode: "practice" }), null);
  });

  it("practice mode uses newest attempt and excludes non-gradable types", () => {
    const latestWrong = qcm(false);
    latestWrong.attempts.push({ isCorrect: true });
    const latestCorrect = typed("QCS", true);
    latestCorrect.attempts.push({ isCorrect: false });
    const rows: ScorableQuestion[] = [
      latestCorrect,
      latestWrong,
      typed("QCS", null, false),
      typed("QROC", null, true),
    ];
    assert.equal(computeSessionScore(rows, { mode: "practice" }), 50);
  });
});

describe("computeTwoSystemScores (Tout ou Rien + Partiel ONLY, NO Amélioré)", () => {
  const qcmOpts = [
    { id: "a", isCorrect: true },
    { id: "b", isCorrect: false },
    { id: "c", isCorrect: true },
    { id: "d", isCorrect: false },
  ];
  const qcsOpts = [
    { id: "x", isCorrect: true },
    { id: "y", isCorrect: false },
  ];

  it("returns ONLY toutOuRien and partiel (no ameliore, no negative marking)", () => {
    const items: TwoSystemScorableQuestion[] = [
      // QCM with 1/2 correct selected -> 0 in Tout ou Rien, 0.5 in Partiel
      { type: "QCM", options: qcmOpts, selectedOptionIds: ["a"], hasAttempt: true, isCorrect: false },
      // QCM with 2 wrong options selected -> 0 in both (never negative!)
      { type: "QCM", options: qcmOpts, selectedOptionIds: ["b", "d"], hasAttempt: true, isCorrect: false },
      // QCS exact match -> 1 in BOTH Tout ou Rien and Partiel
      { type: "QCS", options: qcsOpts, selectedOptionIds: ["x"], hasAttempt: true, isCorrect: true },
      // QCS wrong -> 0 in BOTH Tout ou Rien and Partiel (always binary)
      { type: "QCS", options: qcsOpts, selectedOptionIds: ["x", "y"], hasAttempt: true, isCorrect: false },
    ];

    const scores = computeTwoSystemScores(items, { mode: "exam" });
    assert.deepEqual(Object.keys(scores).sort(), ["partiel", "toutOuRien", "ungradedQrocCount"]);
    assert.equal("ameliore" in (scores as unknown as Record<string, unknown>), false);

    // Tout ou Rien: 1 / 4 = 5.00 / 20
    assert.equal(scores.toutOuRien.gradedCount, 4);
    assert.equal(scores.toutOuRien.points, 1);
    assert.equal(scores.toutOuRien.noteOutOf20, 5);

    // Partiel: (0.5 + 0 + 1 + 0) / 4 = 1.5 / 4 = 7.50 / 20
    assert.equal(scores.partiel.gradedCount, 4);
    assert.equal(scores.partiel.points, 1.5);
    assert.equal(scores.partiel.noteOutOf20, 7.5);
    assert.equal(scores.ungradedQrocCount, 0);
  });

  it("handles QROC self-graded (1/0) and excludes ungraded QROCs (isCorrect === null)", () => {
    const items: TwoSystemScorableQuestion[] = [
      { type: "QCM", options: qcmOpts, selectedOptionIds: ["a", "c"], hasAttempt: true, isCorrect: true },
      { type: "QROC", hasAttempt: true, isCorrect: true },
      { type: "QROC", hasAttempt: true, isCorrect: false },
      { type: "QROC", hasAttempt: true, isCorrect: null },
    ];

    const scores = computeTwoSystemScores(items, { mode: "practice" });
    // 3 graded (1 QCM + 2 self-graded QROCs), 1 ungraded QROC excluded
    assert.equal(scores.toutOuRien.gradedCount, 3);
    assert.equal(scores.toutOuRien.points, 2);
    assert.equal(scores.toutOuRien.noteOutOf20, 13.33);
    assert.equal(scores.partiel.noteOutOf20, 13.33);
    assert.equal(scores.ungradedQrocCount, 1);
  });
});
