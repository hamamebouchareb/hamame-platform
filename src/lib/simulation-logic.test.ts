import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  computeFairRemainingSeconds,
  computeSimulationLeaderboard,
  formatLeaderboardDisplayName,
  parseSimulationDescription,
  selectAdaptiveQuestionIds,
  selectDeterministicQuestionIds,
  serializeSimulationDescription,
  shuffleForStudent,
} from "./simulation-logic";

const MOD_A = "11111111-1111-4111-8111-111111111111";
const MOD_B = "22222222-2222-4222-8222-222222222222";

describe("simulation-logic", () => {
  it("round-trips parseSimulationDescription and serializeSimulationDescription cleanly", () => {
    const serialized = serializeSimulationDescription("  Concours national officiel.  ", {
      accessMode: "pack_required",
      scope: "annales",
      moduleIds: [MOD_A, MOD_B, MOD_A],
    });
    assert.ok(serialized);
    assert.ok(serialized.includes("<!--HAMAME_SIM_CFG:"));

    const parsed = parseSimulationDescription(serialized);
    assert.equal(parsed.description, "Concours national officiel.");
    assert.deepEqual(parsed.config, {
      accessMode: "pack_required",
      scope: "annales",
      moduleIds: [MOD_A, MOD_B],
    });

    // Re-serializing with default config strips the marker completely.
    const stripped = serializeSimulationDescription(serialized, {
      accessMode: "public_free",
      scope: "all",
      moduleIds: [],
    });
    assert.equal(stripped, "Concours national officiel.");

    // Legacy plain-text description falls back to defaults.
    const legacy = parseSimulationDescription("Description classique sans marqueur");
    assert.equal(legacy.description, "Description classique sans marqueur");
    assert.deepEqual(legacy.config, {
      accessMode: "public_free",
      scope: "all",
      moduleIds: [],
    });

    // Null/empty handling
    assert.deepEqual(parseSimulationDescription(null), {
      description: null,
      config: { accessMode: "public_free", scope: "all", moduleIds: [] },
    });
  });

  it("selectDeterministicQuestionIds is consistent across calls and distinct across simulation IDs", () => {
    const candidates = Array.from({ length: 60 }, (_, i) => `q-${i + 1}`);
    const run1 = selectDeterministicQuestionIds("sim-alpha", candidates, 25);
    const run2 = selectDeterministicQuestionIds("sim-alpha", [...candidates].reverse(), 25);
    const otherSim = selectDeterministicQuestionIds("sim-beta", candidates, 25);

    assert.equal(run1.length, 25);
    assert.deepEqual(run1, run2);
    assert.notDeepEqual(run1, otherSim);
  });

  it("shuffleForStudent produces distinct orderings per userId for the exact same question set", () => {
    const selected = Array.from({ length: 30 }, (_, i) => `q-${i + 1}`);
    const orderA = shuffleForStudent("sim-1", "user-alice", selected);
    const orderA2 = shuffleForStudent("sim-1", "user-alice", selected);
    const orderB = shuffleForStudent("sim-1", "user-bob", selected);

    assert.deepEqual(orderA, orderA2);
    assert.deepEqual([...orderA].sort(), [...selected].sort());
    assert.deepEqual([...orderB].sort(), [...selected].sort());
    assert.notDeepEqual(orderA, orderB);
  });

  it("selectAdaptiveQuestionIds builds 50/30/20 mix and falls back cleanly when missedIds is empty", () => {
    const missedIds = Array.from({ length: 20 }, (_, i) => `m-${i}`);
    const unseenIds = Array.from({ length: 20 }, (_, i) => `u-${i}`);
    const masteredIds = Array.from({ length: 20 }, (_, i) => `k-${i}`);

    const targeted = selectAdaptiveQuestionIds({ missedIds, unseenIds, masteredIds, count: 20 });
    assert.equal(targeted.usedFallback, false);
    assert.equal(targeted.ids.length, 20);
    assert.equal(targeted.ids.filter((id) => id.startsWith("m-")).length, 10);
    assert.equal(targeted.ids.filter((id) => id.startsWith("u-")).length, 6);
    assert.equal(targeted.ids.filter((id) => id.startsWith("k-")).length, 4);

    // Brand-new student with empty missedIds -> usedFallback: true, filled from unseen -> mastered.
    const fallback = selectAdaptiveQuestionIds({
      missedIds: [],
      unseenIds: ["u-1", "u-2", "u-3", "u-4", "u-5", "u-6"],
      masteredIds: ["k-1", "k-2", "k-3", "k-4"],
      count: 10,
    });
    assert.equal(fallback.usedFallback, true);
    assert.equal(fallback.ids.length, 10);
    assert.equal(new Set(fallback.ids).size, 10);
  });

  it("computeFairRemainingSeconds caps late joiners and enforces 60s minimum floor", () => {
    const now = new Date("2026-12-24T10:20:00.000Z");
    const endsAt = new Date("2026-12-24T11:00:00.000Z");

    // 40 minutes left on a 60-minute exam -> 2400s
    assert.equal(computeFairRemainingSeconds(endsAt, 60, now), 2400);
    // Remaining time longer than durationMinutes -> capped at durationMinutes * 60
    assert.equal(computeFairRemainingSeconds(endsAt, 30, now), 1800);
    // Almost ended (10s left) or already past -> floored at 60s
    assert.equal(computeFairRemainingSeconds(new Date("2026-12-24T10:20:10.000Z"), 60, now), 60);
    assert.equal(computeFairRemainingSeconds(new Date("2026-12-24T10:19:00.000Z"), 60, now), 60);
  });

  it("formatLeaderboardDisplayName formats privacy-safe names", () => {
    assert.equal(formatLeaderboardDisplayName("Ahmed Benali"), "Ahmed B.");
    assert.equal(formatLeaderboardDisplayName("  Sara   khelifi  "), "Sara K.");
    assert.equal(formatLeaderboardDisplayName("Ahmed"), "Ahmed");
    assert.equal(formatLeaderboardDisplayName("   "), "Étudiant");
    assert.equal(formatLeaderboardDisplayName(null), "Étudiant");
  });

  it("computeSimulationLeaderboard sorts accurately and computes rank, percentile, average, delta, and buckets", () => {
    const entries = [
      {
        userId: "u-slow-tie",
        fullName: "Yacine Mansouri",
        facultyName: "Alger",
        scorePercent: 80, // 16/20 -> 16+
        durationSeconds: 1800,
        completedAt: new Date("2026-12-24T10:30:00.000Z"),
      },
      {
        userId: "u-fast-tie",
        fullName: "Amina Belkacem",
        facultyName: "Constantine",
        scorePercent: 80, // 16/20 -> 16+
        durationSeconds: 1200,
        completedAt: new Date("2026-12-24T10:25:00.000Z"),
      },
      {
        userId: "u-mid",
        fullName: "Karim",
        facultyName: "Oran",
        scorePercent: 65, // 13/20 -> 12-14
        durationSeconds: 1500,
        completedAt: new Date("2026-12-24T10:28:00.000Z"),
      },
      {
        userId: "u-low",
        fullName: null,
        facultyName: "Annaba",
        scorePercent: 45, // 9/20 -> <10
        durationSeconds: 900,
        completedAt: new Date("2026-12-24T10:20:00.000Z"),
      },
    ];

    const lb = computeSimulationLeaderboard(entries, "u-mid");
    assert.equal(lb.participantCount, 4);
    assert.equal(lb.averagePercent, 67.5);
    assert.equal(lb.averageOutOf20, 13.5);
    assert.equal(lb.topPercent, 80);
    assert.equal(lb.topOutOf20, 16);

    assert.equal(lb.top10[0].displayName, "Amina B.");
    assert.equal(lb.top10[1].displayName, "Yacine M.");
    assert.equal(lb.top10[2].displayName, "Karim");
    assert.equal(lb.top10[2].isMe, true);
    assert.equal(lb.top10[3].displayName, "Étudiant");

    assert.deepEqual(lb.me, {
      rank: 3,
      total: 4,
      percentileTop: 75,
      scorePercent: 65,
      scoreOutOf20: 13,
      deltaVsAverageOutOf20: -0.5,
      durationSeconds: 1500,
    });

    assert.deepEqual(lb.distributionBuckets, [
      { label: "<10", count: 1 },
      { label: "10-12", count: 0 },
      { label: "12-14", count: 1 },
      { label: "14-16", count: 0 },
      { label: "16+", count: 2 },
    ]);
  });
});
