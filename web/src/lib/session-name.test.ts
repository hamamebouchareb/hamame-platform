import test from "node:test";
import assert from "node:assert/strict";
import { clampSessionName, SESSION_NAME_MAX_LENGTH } from "./session-name";

test("clampSessionName keeps short names and shortens long ones to the API cap", () => {
  assert.equal(clampSessionName("  Cardiologie — suite "), "Cardiologie — suite");
  assert.equal(clampSessionName("a".repeat(120)), "a".repeat(120));
  const clamped = clampSessionName("a".repeat(121));
  assert.equal(clamped.length, SESSION_NAME_MAX_LENGTH);
  assert.ok(clamped.endsWith("…"));
});
