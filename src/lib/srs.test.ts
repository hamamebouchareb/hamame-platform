import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { computeNextReviewSchedule, DAY_MS, MAX_INTERVAL_DAYS, MIN_EASE_FACTOR } from "./srs";

const NOW = new Date("2026-06-15T12:00:00.000Z");

describe("computeNextReviewSchedule", () => {
  it("quality < 3 (0, 1, 2) resets to 1 day, preserves easeFactor, clears lastReviewedAt, and restarts next quality 4 at 3 days", () => {
    const prevReview = new Date(NOW.getTime() - 30 * DAY_MS);

    for (const quality of [0, 1, 2]) {
      const fromNull = computeNextReviewSchedule({
        easeFactor: 2.5,
        lastReviewedAt: null,
        quality,
        now: NOW,
      });
      assert.equal(fromNull.intervalDays, 1);
      assert.equal(fromNull.easeFactor, 2.5);
      assert.equal(fromNull.lastReviewedAt, null);
      assert.equal(fromNull.dueAt.getTime(), NOW.getTime() + DAY_MS);

      const fromReviewed = computeNextReviewSchedule({
        easeFactor: 2.1,
        lastReviewedAt: prevReview,
        quality,
        now: NOW,
      });
      assert.equal(fromReviewed.intervalDays, 1);
      assert.equal(fromReviewed.easeFactor, 2.1);
      assert.equal(fromReviewed.lastReviewedAt, null);
      assert.equal(fromReviewed.dueAt.getTime(), NOW.getTime() + DAY_MS);

      // Next passing review (quality 4) restarts at 3 days instead of multiplying by stale daysSince
      const nextPass = computeNextReviewSchedule({
        easeFactor: fromReviewed.easeFactor,
        lastReviewedAt: fromReviewed.lastReviewedAt,
        quality: 4,
        now: new Date(NOW.getTime() + DAY_MS),
      });
      assert.equal(nextPass.intervalDays, 3);
      assert.equal(nextPass.lastReviewedAt?.getTime(), NOW.getTime() + DAY_MS);
    }
  });

  it("first success (lastReviewedAt === null) maps quality 3/4/5 to 1/3/6 days and updates EF", () => {
    const q3 = computeNextReviewSchedule({
      easeFactor: 2.5,
      lastReviewedAt: null,
      quality: 3,
      now: NOW,
    });
    assert.equal(q3.intervalDays, 1);
    assert.ok(Math.abs(q3.easeFactor - 2.36) < 1e-9);
    assert.equal(q3.lastReviewedAt, NOW);
    assert.equal(q3.dueAt.getTime(), NOW.getTime() + 1 * DAY_MS);

    const q4 = computeNextReviewSchedule({
      easeFactor: 2.5,
      lastReviewedAt: null,
      quality: 4,
      now: NOW,
    });
    assert.equal(q4.intervalDays, 3);
    assert.ok(Math.abs(q4.easeFactor - 2.5) < 1e-9);
    assert.equal(q4.lastReviewedAt, NOW);
    assert.equal(q4.dueAt.getTime(), NOW.getTime() + 3 * DAY_MS);

    const q5 = computeNextReviewSchedule({
      easeFactor: 2.5,
      lastReviewedAt: null,
      quality: 5,
      now: NOW,
    });
    assert.equal(q5.intervalDays, 6);
    assert.ok(Math.abs(q5.easeFactor - 2.6) < 1e-9);
    assert.equal(q5.lastReviewedAt, NOW);
    assert.equal(q5.dueAt.getTime(), NOW.getTime() + 6 * DAY_MS);
  });

  it("subsequent success scales elapsed daysSince by quality multiplier (3: 1.2x, 4: EF, 5: EF*1.3)", () => {
    const lastReviewedAt = new Date(NOW.getTime() - 10 * DAY_MS);

    const q3 = computeNextReviewSchedule({
      easeFactor: 2.5,
      lastReviewedAt,
      quality: 3,
      now: NOW,
    });
    assert.ok(Math.abs(q3.easeFactor - 2.36) < 1e-9);
    assert.ok(Math.abs(q3.intervalDays - 12) < 1e-9);
    assert.equal(q3.lastReviewedAt, NOW);
    assert.equal(q3.dueAt.getTime(), NOW.getTime() + q3.intervalDays * DAY_MS);

    const q4 = computeNextReviewSchedule({
      easeFactor: 2.5,
      lastReviewedAt,
      quality: 4,
      now: NOW,
    });
    assert.ok(Math.abs(q4.easeFactor - 2.5) < 1e-9);
    assert.ok(Math.abs(q4.intervalDays - 25) < 1e-9);
    assert.equal(q4.lastReviewedAt, NOW);

    const q5 = computeNextReviewSchedule({
      easeFactor: 2.5,
      lastReviewedAt,
      quality: 5,
      now: NOW,
    });
    assert.ok(Math.abs(q5.easeFactor - 2.6) < 1e-9);
    assert.ok(Math.abs(q5.intervalDays - 10 * 2.6 * 1.3) < 1e-9);
    assert.equal(q5.lastReviewedAt, NOW);
  });

  it("floors daysSince at 1 day for same-day subsequent reviews", () => {
    const twoHoursAgo = new Date(NOW.getTime() - 2 * 60 * 60 * 1000);

    const q3 = computeNextReviewSchedule({
      easeFactor: 2.5,
      lastReviewedAt: twoHoursAgo,
      quality: 3,
      now: NOW,
    });
    assert.ok(Math.abs(q3.intervalDays - 1.2) < 1e-9);

    const q4 = computeNextReviewSchedule({
      easeFactor: 2.5,
      lastReviewedAt: twoHoursAgo,
      quality: 4,
      now: NOW,
    });
    assert.ok(Math.abs(q4.intervalDays - 2.5) < 1e-9);
  });

  it("enforces the 1.3 minimum easeFactor floor", () => {
    const result = computeNextReviewSchedule({
      easeFactor: 1.3,
      lastReviewedAt: null,
      quality: 3,
      now: NOW,
    });
    assert.equal(result.easeFactor, MIN_EASE_FACTOR);

    const nearFloor = computeNextReviewSchedule({
      easeFactor: 1.35,
      lastReviewedAt: new Date(NOW.getTime() - 5 * DAY_MS),
      quality: 3,
      now: NOW,
    });
    assert.equal(nearFloor.easeFactor, MIN_EASE_FACTOR);
  });

  it("caps intervalDays at 180 days", () => {
    const longAgo = new Date(NOW.getTime() - 100 * DAY_MS);

    const q4 = computeNextReviewSchedule({
      easeFactor: 2.5,
      lastReviewedAt: longAgo,
      quality: 4,
      now: NOW,
    });
    assert.equal(q4.intervalDays, MAX_INTERVAL_DAYS);
    assert.equal(q4.dueAt.getTime(), NOW.getTime() + MAX_INTERVAL_DAYS * DAY_MS);

    const q5 = computeNextReviewSchedule({
      easeFactor: 2.5,
      lastReviewedAt: longAgo,
      quality: 5,
      now: NOW,
    });
    assert.equal(q5.intervalDays, MAX_INTERVAL_DAYS);
    assert.equal(q5.dueAt.getTime(), NOW.getTime() + MAX_INTERVAL_DAYS * DAY_MS);
  });
});
