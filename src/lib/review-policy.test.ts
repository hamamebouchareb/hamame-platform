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
  countReview(stats, { lastReviewedAt: null, dueAt: now }, now);
  countReview(stats, { lastReviewedAt: new Date("2026-12-10T23:00Z"), dueAt: new Date("2026-12-31T23:00Z") }, now);
  countReview(stats, { lastReviewedAt: now, dueAt: new Date("2027-01-07T22:59Z") }, now);
  countReview(stats, { lastReviewedAt: null, dueAt: new Date("2027-01-07T23:00Z") }, now);
  assert.equal(stats.totalQueued, 4);
  assert.equal(stats.masteredCount, 1);
  assert.equal(stats.dueLaterToday, 0);
  assert.equal(stats.nextDueAt, "2026-12-31T23:00:00.000Z");
  assert.equal(stats.forecast[0].date, "2027-01-01");
  assert.deepEqual(stats.forecast.map(({ count }) => count), [1, 0, 0, 0, 0, 0, 1]);
});

test("dueLaterToday counts items due after now on the same Algeria date and nextDueAt picks earliest future dueAt", () => {
  // 14:00 Algiers time (13:00Z) on 2026-06-15
  const now = new Date("2026-06-15T13:00:00.000Z");
  const stats = newReviewStats(now);
  // Already due (should NOT count in dueLaterToday or nextDueAt)
  countReview(stats, { lastReviewedAt: null, dueAt: new Date("2026-06-15T12:00:00.000Z") }, now);
  // Later today in Algiers (18:00 Algiers = 17:00Z)
  countReview(stats, { lastReviewedAt: null, dueAt: new Date("2026-06-15T17:00:00.000Z") }, now);
  // Later today in Algiers (23:30 Algiers = 22:30Z)
  countReview(stats, { lastReviewedAt: null, dueAt: new Date("2026-06-15T22:30:00.000Z") }, now);
  // Tomorrow in Algiers (00:15 Algiers on June 16 = 23:15Z on June 15)
  countReview(stats, { lastReviewedAt: null, dueAt: new Date("2026-06-15T23:15:00.000Z") }, now);

  assert.equal(stats.totalQueued, 4);
  assert.equal(stats.dueLaterToday, 2);
  assert.equal(stats.nextDueAt, "2026-06-15T17:00:00.000Z");
  assert.equal(stats.forecast[0].date, "2026-06-16");
  assert.equal(stats.forecast[0].count, 1);
});
