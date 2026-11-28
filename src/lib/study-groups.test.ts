import { describe, it } from "node:test";
import assert from "node:assert/strict";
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
});
