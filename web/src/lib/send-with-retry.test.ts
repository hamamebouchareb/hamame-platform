import test from "node:test";
import assert from "node:assert/strict";
import { sendWithRetry } from "./send-with-retry";

const CLOSED = new Error("closed");
const isFinalRejection = (error: unknown) => error === CLOSED;

/** Virtual clock: waits and slow sends advance it instantly. */
function clock() {
  let time = 0;
  const waits: number[] = [];
  return {
    waits,
    now: () => time,
    advance: (ms: number) => {
      time += ms;
    },
    wait: async (ms: number) => {
      waits.push(ms);
      time += ms;
    },
  };
}

test("retries only the failed items, with backoff, until all are delivered", async () => {
  const c = clock();
  const calls: Record<string, number> = {};
  const result = await sendWithRetry(
    ["a", "b"],
    async (item) => {
      calls[item] = (calls[item] ?? 0) + 1;
      if (item === "b" && calls[item] < 3) throw new Error("network");
    },
    { isFinalRejection, now: c.now, wait: c.wait }
  );
  assert.deepEqual(result, { failed: [], rejected: [] });
  assert.deepEqual(calls, { a: 1, b: 3 });
  assert.deepEqual(c.waits, [1000, 2000]);
});

test("reports undelivered items as failed once retries run out", async () => {
  const c = clock();
  const result = await sendWithRetry(
    ["a", "b"],
    async (item) => {
      if (item === "b") throw new Error("network");
    },
    { isFinalRejection, now: c.now, wait: c.wait }
  );
  assert.deepEqual(result, { failed: ["b"], rejected: [] });
  assert.deepEqual(c.waits, [1000, 2000, 4000]);
});

test("never retries an item the server refused for good", async () => {
  let calls = 0;
  const result = await sendWithRetry(
    ["a"],
    async () => {
      calls += 1;
      throw CLOSED;
    },
    { isFinalRejection }
  );
  assert.deepEqual(result, { failed: [], rejected: ["a"] });
  assert.equal(calls, 1);
});

test("stops after 25 s without progress and keeps untried items as failed", async () => {
  const c = clock();
  const tried: number[] = [];
  const items = Array.from({ length: 30 }, (_, i) => i);
  const result = await sendWithRetry(
    items,
    async (item) => {
      tried.push(item);
      if (item % 6 === 0) c.advance(20_000);
      throw new Error("timeout");
    },
    { isFinalRejection, now: c.now, wait: c.wait }
  );
  assert.deepEqual([...result.failed].sort((x, y) => x - y), items);
  assert.equal(tried.length, 12);
});

test("a slow connection that keeps delivering is not cut off", async () => {
  const c = clock();
  const result = await sendWithRetry(
    Array.from({ length: 30 }, (_, i) => i),
    async (item) => {
      if (item % 6 === 0) c.advance(20_000);
    },
    { isFinalRejection, now: c.now, wait: c.wait }
  );
  assert.deepEqual(result.failed, []);
});
