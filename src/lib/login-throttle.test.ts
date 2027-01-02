import test from "node:test";
import assert from "node:assert/strict";
import {
  clearLoginFailures,
  LOGIN_FAILURE_WINDOW_MS,
  LOGIN_MAX_FAILURES,
  loginAttemptKeys,
  releaseLoginAttempt,
  reserveLoginAttempt,
} from "./login-throttle";

const NOW = 1_700_000_000_000;

test("blocks the 11th attempt, then allows again after 15 minutes", () => {
  const keys = loginAttemptKeys({ email: "window@example.dz" });
  for (let i = 0; i < LOGIN_MAX_FAILURES; i++) assert.equal(reserveLoginAttempt(keys, NOW), null);
  assert.equal(reserveLoginAttempt(keys, NOW + 60_000), 14 * 60);
  assert.equal(reserveLoginAttempt(keys, NOW + LOGIN_FAILURE_WINDOW_MS), null);
});

test("every format of a phone number shares one counter", () => {
  const formats = ["0555123456", "+213 555 12 34 56", "00213555123456"];
  for (let i = 0; i < LOGIN_MAX_FAILURES; i++) {
    reserveLoginAttempt(loginAttemptKeys({ phone: formats[i % 3] }), NOW);
  }
  assert.notEqual(reserveLoginAttempt(loginAttemptKeys({ phone: "+213555123456" }), NOW), null);
});

test("adding a throwaway email does not reset the counter of the phone being attacked", () => {
  for (let i = 0; i < LOGIN_MAX_FAILURES; i++) {
    reserveLoginAttempt(loginAttemptKeys({ email: `decoy${i}@example.dz`, phone: "0666000001" }), NOW);
  }
  assert.notEqual(
    reserveLoginAttempt(loginAttemptKeys({ email: "decoy-new@example.dz", phone: "0666000001" }), NOW),
    null
  );
});

test("a server error gives the attempt back, and a correct password resets the counter", () => {
  const keys = loginAttemptKeys({ email: "release@example.dz" });
  for (let i = 0; i < LOGIN_MAX_FAILURES; i++) reserveLoginAttempt(keys, NOW);
  releaseLoginAttempt(keys);
  assert.equal(reserveLoginAttempt(keys, NOW), null);
  assert.notEqual(reserveLoginAttempt(keys, NOW), null);
  clearLoginFailures(keys);
  assert.equal(reserveLoginAttempt(keys, NOW), null);
});
