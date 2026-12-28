import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { Request, Response } from "express";
import apiRoutes from "../routes";
import studyGroupsRouter, { serializeGroup } from "../routes/studyGroups.routes";

describe("studyGroups routes & serialization", () => {
  it("serializeGroup includes myRole and hasPendingRequest", () => {
    const base = {
      id: "g-1",
      name: "Cardio Alger",
      description: "Révision",
      facultyId: "f-1",
      yearId: "y-1",
      universityId: null,
      joinPolicy: "request",
      createdAt: new Date("2026-11-28T00:00:00.000Z"),
      faculty: { id: "f-1", name: "Alger" },
      year: { id: "y-1", label: "Résidanat" },
      _count: { members: 4 },
    };
    const pending = serializeGroup(base, null, true);
    assert.equal(pending.hasPendingRequest, true);
    assert.equal(pending.myRole, null);
    assert.equal(pending.memberCount, 4);

    const member = serializeGroup(base, "member", false);
    assert.equal(member.hasPendingRequest, false);
    assert.equal(member.myRole, "member");
  });

  it("registers DELETE /:id/members/:memberId and DELETE /:id/announcements/:announcementId", () => {
    const stack = (
      studyGroupsRouter as unknown as {
        stack: Array<{ route?: { path: string; methods: Record<string, boolean> } }>;
      }
    ).stack;

    const hasKick = stack.some(
      (entry) => entry.route?.path === "/:id/members/:memberId" && entry.route.methods.delete
    );
    const hasDeleteAnnouncement = stack.some(
      (entry) =>
        entry.route?.path === "/:id/announcements/:announcementId" && entry.route.methods.delete
    );
    assert.equal(hasKick, true);
    assert.equal(hasDeleteAnnouncement, true);
  });

  it("disables student /api/groups routes with 410 GROUPS_DISABLED", () => {
    const stack = (
      apiRoutes as unknown as {
        stack: Array<{
          regexp?: RegExp;
          handle: (req: Request, res: Response, next: () => void) => void;
        }>;
      }
    ).stack;

    const groupsLayer = stack.find((layer) => layer.regexp?.source.includes("groups") && layer.regexp.test("/groups"));
    assert.ok(groupsLayer, "Expected /groups middleware layer to be mounted on apiRoutes");

    let statusCode = 0;
    let body: unknown = null;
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

    groupsLayer.handle({ method: "GET", url: "/" } as Request, res, () => {});
    assert.equal(statusCode, 410);
    assert.equal((body as { error?: string })?.error, "GROUPS_DISABLED");
  });
});
