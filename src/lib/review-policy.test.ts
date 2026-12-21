import assert from "node:assert/strict";
import test from "node:test";
import { autoReviewEnabled, countReview, newReviewStats, reviewQuestion } from "./review-policy";

test("auto-revision defaults on but respects a saved opt-out", () => {
  assert.equal(autoReviewEnabled(null), true);
  assert.equal(autoReviewEnabled({ isEnabled: false }), false);
  assert.equal(autoReviewEnabled({ isEnabled: true }), true);
});

test("a locked review omits answer flags and explanations without modifying the source", () => {
  const question = {
    bodyRichtext: { media: ["example"] },
    explanationRichtext: { text: "Explanation" },
    options: [{ id: "a", bodyText: "A", orderIndex: 1, isCorrect: true }],
  };
  const locked = reviewQuestion(question, true);
  assert.equal(locked.explanationRichtext, null);
  assert.equal(locked.explanationLocked, true);
  assert.equal(locked.bodyRichtext, null);
  assert.deepEqual(locked.options, []);
  assert.deepEqual(reviewQuestion(question, false), { ...question, explanationLocked: false });
});

test("forecast uses the next seven Algeria dates, even across years; maturity needs a previous review", () => {
  const now = new Date("2026-12-31T22:59:59Z");
  const stats = newReviewStats(now);
  countReview(stats, { lastReviewedAt: null, dueAt: now });
  countReview(stats, { lastReviewedAt: new Date("2026-12-10T23:00Z"), dueAt: new Date("2026-12-31T23:00Z") });
  countReview(stats, { lastReviewedAt: now, dueAt: new Date("2027-01-07T22:59Z") });
  countReview(stats, { lastReviewedAt: null, dueAt: new Date("2027-01-07T23:00Z") });
  assert.equal(stats.totalQueued, 4);
  assert.equal(stats.masteredCount, 1);
  assert.equal(stats.forecast[0].date, "2027-01-01");
  assert.deepEqual(stats.forecast.map(({ count }) => count), [1, 0, 0, 0, 0, 0, 1]);
});
