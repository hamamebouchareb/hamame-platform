import test from "node:test";
import assert from "node:assert/strict";
import {
  purgeExpiredDirectMessages,
  resolveDmRetentionDays,
} from "./purgeExpiredDirectMessages";

const MS_PER_DAY = 24 * 60 * 60 * 1000;

function withEnv(value: string | undefined, fn: () => Promise<void> | void) {
  const prev = process.env.DM_RETENTION_DAYS;
  if (value === undefined) delete process.env.DM_RETENTION_DAYS;
  else process.env.DM_RETENTION_DAYS = value;
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      if (prev === undefined) delete process.env.DM_RETENTION_DAYS;
      else process.env.DM_RETENTION_DAYS = prev;
    });
}

test("purgeExpiredDirectMessages defaults to 30-day cutoff and calls deleteMany", async () => {
  await withEnv(undefined, async () => {
    const fixedNow = new Date("2026-12-19T03:00:00.000Z");
    const calls: unknown[] = [];
    const fakeDb = {
      directMessage: {
        deleteMany: (async (args: unknown) => {
          calls.push(args);
          return { count: 7 };
        }) as never,
      },
    };

    const res = await purgeExpiredDirectMessages({ now: fixedNow, db: fakeDb });
    assert.deepEqual(res, { deleted: 7, skipped: false });
    assert.equal(calls.length, 1);
    const where = (calls[0] as { where: { createdAt: { lt: Date } } }).where;
    assert.equal(where.createdAt.lt.getTime(), fixedNow.getTime() - 30 * MS_PER_DAY);
  });
});

test("purgeExpiredDirectMessages respects custom DM_RETENTION_DAYS and clamps to [1, 365]", async () => {
  await withEnv("14", async () => {
    const fixedNow = new Date("2026-12-19T03:00:00.000Z");
    let receivedCutoff: Date | null = null;
    const fakeDb = {
      directMessage: {
        deleteMany: (async (args: { where: { createdAt: { lt: Date } } }) => {
          receivedCutoff = args.where.createdAt.lt;
          return { count: 2 };
        }) as never,
      },
    };

    const res = await purgeExpiredDirectMessages({ now: fixedNow, db: fakeDb });
    assert.deepEqual(res, { deleted: 2, skipped: false });
    assert.ok(receivedCutoff !== null);
    assert.equal(
      (receivedCutoff as Date).getTime(),
      fixedNow.getTime() - 14 * MS_PER_DAY
    );
  });

  assert.equal(resolveDmRetentionDays("999"), 365);
  assert.equal(resolveDmRetentionDays("invalid"), 30);
});

test("purgeExpiredDirectMessages skips deletion when DM_RETENTION_DAYS is 0 or off", async () => {
  for (const val of ["0", "off", "OFF"]) {
    await withEnv(val, async () => {
      let called = false;
      const fakeDb = {
        directMessage: {
          deleteMany: (async () => {
            called = true;
            return { count: 99 };
          }) as never,
        },
      };
      const res = await purgeExpiredDirectMessages({ db: fakeDb });
      assert.deepEqual(res, { deleted: 0, skipped: true });
      assert.equal(called, false);
    });
  }
});

test("purgeExpiredDirectMessages swallows DB errors cleanly without throwing", async () => {
  await withEnv(undefined, async () => {
    const origError = console.error;
    let logged = false;
    console.error = () => {
      logged = true;
    };
    try {
      const fakeDb = {
        directMessage: {
          deleteMany: (async () => {
            throw new Error("Simulated DB connection timeout");
          }) as never,
        },
      };
      const res = await purgeExpiredDirectMessages({ db: fakeDb });
      assert.deepEqual(res, { deleted: 0, skipped: false });
      assert.equal(logged, true);
    } finally {
      console.error = origError;
    }
  });
});
