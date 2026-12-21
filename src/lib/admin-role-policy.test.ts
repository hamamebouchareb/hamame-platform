import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { canManageUser, type UserMutation } from "./admin-role-policy";

const accountActions: UserMutation[] = [
  "verify-email", "suspend", "reactivate", "qcm-block", "qcm-unblock", "limits", "badge",
];
const roleActions = (roleName: string): UserMutation[] => [
  { type: "grant", roleName }, { type: "revoke", roleName },
];

describe("canManageUser", () => {
  for (const protectedRole of ["admin", "super_admin"]) {
    it(`reserves both grant and revoke of ${protectedRole} for super_admin`, () => {
      for (const action of roleActions(protectedRole)) {
        assert.equal(canManageUser(["admin", "moderator"], [], action), false);
        assert.equal(canManageUser(["super_admin"], ["student_free"], action), true);
      }
    });

    it(`protects multi-role ${protectedRole} targets even for ordinary role changes`, () => {
      const target = ["student_free", protectedRole, "instructor"];
      for (const action of [...accountActions, ...roleActions("instructor"), "restrict"] as const) {
        assert.equal(canManageUser(["moderator", "admin"], target, action), false);
        assert.equal(canManageUser(["moderator"], target, action), false);
      }
    });
  }

  it("allows admins to manage ordinary accounts and super_admins to manage admins", () => {
    for (const action of [...accountActions, ...roleActions("instructor"), "restrict"] as const) {
      assert.equal(canManageUser(["admin"], ["institution_admin"], action), true);
      assert.equal(canManageUser(["admin", "super_admin"], ["admin"], action), true);
    }
  });

  it("keeps super_admin immune to suspension, QCM blocking and restriction", () => {
    for (const action of ["suspend", "qcm-block", "restrict"] as const) {
      assert.equal(canManageUser(["super_admin"], ["super_admin"], action), false);
    }
    for (const action of ["reactivate", "qcm-unblock", "limits"] as const) {
      assert.equal(canManageUser(["super_admin"], ["super_admin"], action), true);
    }
  });

  it("allows moderators to restrict ordinary users only, not peers or other actions", () => {
    assert.equal(canManageUser(["moderator"], [], "restrict"), true);
    assert.equal(canManageUser(["moderator"], ["moderator"], "restrict"), false);
    assert.equal(canManageUser(["admin"], ["moderator"], "restrict"), true);
    for (const action of [...accountActions, ...roleActions("instructor")]) {
      assert.equal(canManageUser(["moderator"], [], action), false);
    }
    assert.equal(canManageUser([], [], "restrict"), false);
    assert.equal(canManageUser(["student_free"], [], "limits"), false);
  });
});
