import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { PrismaClient } from "@prisma/client";
import {
  isLeaderboardExcludedUser,
  rankScoreEntries,
  refreshLeaderboardForCohort,
} from "./generateLeaderboardSnapshots";
import { refreshContributorsLeaderboardForCohort } from "./generateContributorsLeaderboardSnapshots";

describe("leaderboard filters & cohort refresh", () => {
  it("excludes QA and smoke-test accounts while keeping real students", () => {
    assert.equal(isLeaderboardExcludedUser({ email: "smoke-123@hamame.dz", fullName: "Student" }), true);
    assert.equal(isLeaderboardExcludedUser({ email: "qa-audit@hamame.dz", fullName: "Test" }), true);
    assert.equal(isLeaderboardExcludedUser({ email: "real@example.com", fullName: "QA Audit User" }), true);
    assert.equal(isLeaderboardExcludedUser({ email: "real@example.com", fullName: "SmokeTest Account" }), true);

    assert.equal(isLeaderboardExcludedUser({ email: "amine.med@univ-alger.dz", fullName: "Amine Benali" }), false);
    assert.equal(isLeaderboardExcludedUser({ email: "sara@gmail.com", fullName: "Sara K." }), false);
  });

  it("rankScoreEntries drops 0% / null averages and ranks descending", () => {
    const ranked = rankScoreEntries([
      { userId: "u-zero", avgScore: "0" },
      { userId: "u-null", avgScore: null },
      { userId: "u-mid", avgScore: "62.5" },
      { userId: "u-top", avgScore: "91.2" },
    ]);

    assert.equal(ranked.length, 2);
    assert.deepEqual(ranked, [
      { userId: "u-top", avgScore: 91.2, rank: 1 },
      { userId: "u-mid", avgScore: 62.5, rank: 2 },
    ]);
  });

  it("refreshLeaderboardForCohort and refreshContributorsLeaderboardForCohort swallow DB errors cleanly", async () => {
    const failingDb = {
      $queryRaw: async () => {
        throw new Error("DB unreachable");
      },
    } as unknown as PrismaClient;

    const origErr = console.error;
    console.error = () => {};
    try {
      const scoreRes = await refreshLeaderboardForCohort("fac-1", "yr-1", failingDb);
      const contribRes = await refreshContributorsLeaderboardForCohort("fac-1", "yr-1", failingDb);
      assert.equal(scoreRes, null);
      assert.equal(contribRes, null);
    } finally {
      console.error = origErr;
    }
  });
});
