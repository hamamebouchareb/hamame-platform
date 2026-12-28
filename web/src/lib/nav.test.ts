import { test } from "node:test";
import assert from "node:assert/strict";
import { ADMIN_NAV, PRIMARY_NAV, SECONDARY_NAV, adminNavForRoles } from "./nav";

test("ADMIN_NAV excludes legacy wallet, payouts, and points routes while keeping packs and codes", () => {
  const hrefs = new Set(ADMIN_NAV.map((item) => item.href));
  assert.equal(hrefs.has("/admin/wallet"), false);
  assert.equal(hrefs.has("/admin/payouts"), false);
  assert.equal(hrefs.has("/admin/points"), false);
  assert.equal(hrefs.has("/admin/packs"), true);
  assert.equal(hrefs.has("/admin/codes"), true);
});

test("adminNavForRoles for support_agent includes /admin/codes and excludes /admin/wallet", () => {
  const entries = adminNavForRoles(["support_agent"]);
  const hrefs = new Set(entries.map((item) => item.href));
  assert.equal(hrefs.has("/admin/codes"), true);
  assert.equal(hrefs.has("/admin/wallet"), false);
});

test("student PRIMARY_NAV and SECONDARY_NAV exclude disabled /groups route", () => {
  const allStudentHrefs = new Set([...PRIMARY_NAV, ...SECONDARY_NAV].map((item) => item.href));
  assert.equal(allStudentHrefs.has("/groups"), false);
});
