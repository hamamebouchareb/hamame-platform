import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { computeSessionScore, gradeAnswer, type ScorableQuestion } from "./scoring";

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
