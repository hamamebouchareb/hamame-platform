import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";
import {
  getOrLoadCached,
  getOrLoadCachedSWR,
  invalidateResponseCache,
  resetResponseCacheForTests,
} from "./response-cache";

describe("response-cache", () => {
  beforeEach(() => {
    resetResponseCacheForTests();
  });

  it("returns cached value within TTL without re-invoking loader", async () => {
    let calls = 0;
    const loader = async () => {
      calls += 1;
      return { count: 42 };
    };

    const first = await getOrLoadCached("curriculum:faculties", 60_000, loader, {
      bypassTestMode: true,
    });
    const second = await getOrLoadCached("curriculum:faculties", 60_000, loader, {
      bypassTestMode: true,
    });

    assert.deepEqual(first, { count: 42 });
    assert.deepEqual(second, { count: 42 });
    assert.equal(calls, 1);
  });

  it("coalesces 10 concurrent requests for the same key into a single loader call (stampede protection)", async () => {
    let calls = 0;
    const loader = async () => {
      calls += 1;
      await new Promise((resolve) => setTimeout(resolve, 25));
      return { items: ["alger", "constantine"] };
    };

    const results = await Promise.all(
      Array.from({ length: 10 }, () =>
        getOrLoadCached("counts:packs:national", 60_000, loader, { bypassTestMode: true })
      )
    );

    assert.equal(calls, 1);
    for (const res of results) {
      assert.deepEqual(res, { items: ["alger", "constantine"] });
    }
  });

  it("does not cache rejected loader promises and clears in-flight state cleanly", async () => {
    let calls = 0;
    await assert.rejects(
      () =>
        getOrLoadCached(
          "sim:lb:broken",
          60_000,
          async () => {
            calls += 1;
            throw new Error("DB transient error");
          },
          { bypassTestMode: true }
        ),
      /DB transient error/
    );

    // Subsequent call must retry and succeed.
    const recovered = await getOrLoadCached(
      "sim:lb:broken",
      60_000,
      async () => {
        calls += 1;
        return { ok: true };
      },
      { bypassTestMode: true }
    );

    assert.equal(calls, 2);
    assert.deepEqual(recovered, { ok: true });
  });

  it("invalidateResponseCache(prefix) evicts only matching keys", async () => {
    let currCalls = 0;
    let countCalls = 0;

    await getOrLoadCached(
      "curriculum:faculties",
      60_000,
      async () => {
        currCalls += 1;
        return "fac-v1";
      },
      { bypassTestMode: true }
    );
    await getOrLoadCached(
      "counts:coverage",
      60_000,
      async () => {
        countCalls += 1;
        return "cov-v1";
      },
      { bypassTestMode: true }
    );

    invalidateResponseCache("curriculum:");

    const currAfter = await getOrLoadCached(
      "curriculum:faculties",
      60_000,
      async () => {
        currCalls += 1;
        return "fac-v2";
      },
      { bypassTestMode: true }
    );
    const countAfter = await getOrLoadCached(
      "counts:coverage",
      60_000,
      async () => {
        countCalls += 1;
        return "cov-v2";
      },
      { bypassTestMode: true }
    );

    assert.equal(currAfter, "fac-v2");
    assert.equal(currCalls, 2);
    assert.equal(countAfter, "cov-v1");
    assert.equal(countCalls, 1);
  });

  it("SWR returns stale value immediately past fresh TTL and refreshes in background", async () => {
    let version = 0;
    const loader = async () => {
      version += 1;
      await new Promise((resolve) => setTimeout(resolve, 15));
      return { version };
    };

    const initial = await getOrLoadCachedSWR("counts:packs:swr", 40, 5_000, loader, {
      bypassTestMode: true,
    });
    assert.deepEqual(initial, { version: 1 });

    // Wait past fresh TTL (40ms) while staying inside stale window (5s).
    await new Promise((resolve) => setTimeout(resolve, 55));

    const staleHit = await getOrLoadCachedSWR("counts:packs:swr", 40, 5_000, loader, {
      bypassTestMode: true,
    });
    assert.deepEqual(staleHit, { version: 1 });

    // Wait for the 15ms background refresh to complete (still within the new 40ms fresh TTL).
    await new Promise((resolve) => setTimeout(resolve, 25));

    const refreshed = await getOrLoadCachedSWR("counts:packs:swr", 40, 5_000, loader, {
      bypassTestMode: true,
    });
    assert.deepEqual(refreshed, { version: 2 });
    assert.equal(version, 2);
  });

  it("SWR coalesces concurrent stale hits into a single background refresh", async () => {
    let calls = 0;
    const loader = async () => {
      calls += 1;
      await new Promise((resolve) => setTimeout(resolve, 30));
      return { calls };
    };

    await getOrLoadCachedSWR("public:stats:coalesce", 10, 5_000, loader, {
      bypassTestMode: true,
    });
    assert.equal(calls, 1);

    await new Promise((resolve) => setTimeout(resolve, 25));

    const staleResults = await Promise.all(
      Array.from({ length: 8 }, () =>
        getOrLoadCachedSWR("public:stats:coalesce", 10, 5_000, loader, {
          bypassTestMode: true,
        })
      )
    );
    for (const r of staleResults) {
      assert.deepEqual(r, { calls: 1 });
    }

    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(calls, 2);
  });

  it("SWR swallows background refresh failure safely without rejecting caller", async () => {
    let attempts = 0;
    const initial = await getOrLoadCachedSWR(
      "curriculum:swr-fail",
      10,
      5_000,
      async () => {
        attempts += 1;
        return { ok: "v1" };
      },
      { bypassTestMode: true }
    );
    assert.deepEqual(initial, { ok: "v1" });

    await new Promise((resolve) => setTimeout(resolve, 25));

    // Caller must still receive stale value even when background refresh throws.
    const staleVal = await getOrLoadCachedSWR(
      "curriculum:swr-fail",
      10,
      5_000,
      async () => {
        attempts += 1;
        throw new Error("Simulated transient DB failure");
      },
      { bypassTestMode: true }
    );
    assert.deepEqual(staleVal, { ok: "v1" });

    await new Promise((resolve) => setTimeout(resolve, 25));
    assert.equal(attempts, 2);
  });

  it("invalidateResponseCache evicts stale entries and prevents stale reads", async () => {
    let calls = 0;
    await getOrLoadCachedSWR(
      "counts:packs:evict",
      10,
      60_000,
      async () => {
        calls += 1;
        return "old";
      },
      { bypassTestMode: true }
    );

    await new Promise((resolve) => setTimeout(resolve, 25));
    invalidateResponseCache("counts:packs:");

    const after = await getOrLoadCachedSWR(
      "counts:packs:evict",
      10,
      60_000,
      async () => {
        calls += 1;
        return "fresh";
      },
      { bypassTestMode: true }
    );
    assert.equal(after, "fresh");
    assert.equal(calls, 2);
  });
});
