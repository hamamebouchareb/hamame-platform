import { test } from "node:test";
import assert from "node:assert/strict";
import type { NextFunction, Request, Response } from "express";
import { listMessages, messagesQuerySchema } from "./dms.routes";
import { prisma } from "../lib/prisma";
import { ApiError } from "../lib/errors";

const ME_ID = "11111111-1111-4111-8111-111111111111";
const OTHER_ID = "22222222-2222-4222-8222-222222222222";
const CONV_ID = "33333333-3333-4333-8333-333333333333";

function makeReq(overrides: Partial<Request> = {}): Request {
  return {
    body: {},
    params: { id: CONV_ID },
    query: { limit: 50 },
    auth: { userId: ME_ID, tokenVersion: 1, roles: ["student_free"] },
    ...overrides,
  } as unknown as Request;
}

function makeRes() {
  let statusCode = 0;
  let body: unknown = undefined;
  const res = {
    status(code: number) {
      statusCode = code;
      return res;
    },
    json(payload: unknown) {
      body = payload;
      return res;
    },
  } as unknown as Response;
  return {
    res,
    getStatus: () => statusCode,
    getBody: () => body,
  };
}

function makeNext() {
  let capturedError: unknown = null;
  const next: NextFunction = (err?: unknown) => {
    if (err) capturedError = err;
  };
  return {
    next,
    getError: () => capturedError,
  };
}

async function withPrismaStubs(
  stubs: Record<string, Record<string, unknown>>,
  fn: () => Promise<void>
): Promise<void> {
  const target = prisma as unknown as Record<string, unknown>;
  const prevDescriptors = new Map<string, PropertyDescriptor | undefined>();
  for (const [model, stub] of Object.entries(stubs)) {
    prevDescriptors.set(model, Object.getOwnPropertyDescriptor(target, model));
    Object.defineProperty(target, model, {
      value: stub,
      configurable: true,
      writable: true,
    });
  }
  try {
    await fn();
  } finally {
    for (const [model, desc] of prevDescriptors.entries()) {
      if (desc) {
        Object.defineProperty(target, model, desc);
      } else {
        delete target[model];
      }
    }
  }
}

const VALID_CONVERSATION = {
  id: CONV_ID,
  userAId: ME_ID,
  userBId: OTHER_ID,
  userA: { id: ME_ID, fullName: "Amine", status: "active" },
  userB: { id: OTHER_ID, fullName: "Yasmine", status: "active" },
};

test("messagesQuerySchema rejects when both after and before are provided", () => {
  const parsed = messagesQuerySchema.safeParse({
    limit: 20,
    after: "2026-12-27T10:00:00.000Z",
    before: "2026-12-27T11:00:00.000Z",
  });
  assert.equal(parsed.success, false);
});

test("listMessages with ?before= returns hasMore: true and older messages in ascending order", async () => {
  const beforeIso = "2026-12-27T10:05:00.000Z";
  let capturedFindManyArgs: Record<string, unknown> | null = null;

  // Prisma returns desc order with limit + 1 = 3 rows when limit = 2
  const descRows = [
    {
      id: "m3",
      senderId: OTHER_ID,
      body: "Message 3",
      readAt: null,
      createdAt: new Date("2026-12-27T10:03:00.000Z"),
    },
    {
      id: "m2",
      senderId: ME_ID,
      body: "Message 2",
      readAt: new Date("2026-12-27T10:04:00.000Z"),
      createdAt: new Date("2026-12-27T10:02:00.000Z"),
    },
    {
      id: "m1",
      senderId: OTHER_ID,
      body: "Message 1 (extra row proves hasMore)",
      readAt: null,
      createdAt: new Date("2026-12-27T10:01:00.000Z"),
    },
  ];

  await withPrismaStubs(
    {
      conversation: {
        findFirst: async () => VALID_CONVERSATION,
      },
      directMessage: {
        findMany: async (args: Record<string, unknown>) => {
          capturedFindManyArgs = args;
          return [...descRows];
        },
        findFirst: async () => ({ createdAt: new Date("2026-12-27T10:02:00.000Z") }),
      },
    },
    async () => {
      const req = makeReq({
        params: { id: CONV_ID },
        query: { limit: 2, before: beforeIso } as unknown as Request["query"],
      });
      const { res, getStatus, getBody } = makeRes();
      const { next, getError } = makeNext();

      await listMessages(req, res, next);

      assert.equal(getError(), null);
      assert.equal(getStatus(), 200);
      assert.ok(capturedFindManyArgs);
      assert.equal(capturedFindManyArgs.take, 3);
      assert.deepEqual(capturedFindManyArgs.orderBy, { createdAt: "desc" });
      assert.deepEqual(capturedFindManyArgs.where, {
        conversationId: CONV_ID,
        createdAt: { lt: new Date(beforeIso) },
      });

      const payload = getBody() as {
        messages: Array<{ id: string }>;
        hasMore: boolean;
        otherUserLastReadAt: string | null;
      };
      assert.equal(payload.hasMore, true);
      assert.deepEqual(
        payload.messages.map((m) => m.id),
        ["m2", "m3"]
      );
      assert.equal(payload.otherUserLastReadAt, "2026-12-27T10:02:00.000Z");
    }
  );
});

test("listMessages with ?after= returns otherUserLastReadAt accurately during incremental polling", async () => {
  const afterIso = "2026-12-27T10:05:00.000Z";
  const lastReadDate = new Date("2026-12-27T10:04:30.000Z");
  let capturedFindFirstArgs: Record<string, unknown> | null = null;

  await withPrismaStubs(
    {
      conversation: {
        findFirst: async () => VALID_CONVERSATION,
      },
      directMessage: {
        findMany: async () => [],
        findFirst: async (args: Record<string, unknown>) => {
          capturedFindFirstArgs = args;
          return { createdAt: lastReadDate };
        },
      },
    },
    async () => {
      const req = makeReq({
        params: { id: CONV_ID },
        query: { limit: 50, after: afterIso } as unknown as Request["query"],
      });
      const { res, getStatus, getBody } = makeRes();
      const { next, getError } = makeNext();

      await listMessages(req, res, next);

      assert.equal(getError(), null);
      assert.equal(getStatus(), 200);
      assert.ok(capturedFindFirstArgs);
      assert.deepEqual(capturedFindFirstArgs.where, {
        conversationId: CONV_ID,
        senderId: ME_ID,
        readAt: { not: null },
      });

      const payload = getBody() as {
        messages: unknown[];
        hasMore: boolean;
        otherUserLastReadAt: string | null;
      };
      assert.deepEqual(payload.messages, []);
      assert.equal(payload.hasMore, false);
      assert.equal(payload.otherUserLastReadAt, lastReadDate.toISOString());
    }
  );
});

test("listMessages rejects non-participants with 404 CONVERSATION_NOT_FOUND", async () => {
  await withPrismaStubs(
    {
      conversation: {
        findFirst: async () => null,
      },
    },
    async () => {
      const req = makeReq({
        params: { id: CONV_ID },
        query: { limit: 50 } as unknown as Request["query"],
      });
      const { res } = makeRes();
      const { next, getError } = makeNext();

      await listMessages(req, res, next);

      const err = getError();
      assert.ok(err instanceof ApiError);
      assert.equal(err.statusCode, 404);
      assert.equal(err.code, "CONVERSATION_NOT_FOUND");
    }
  );
});
