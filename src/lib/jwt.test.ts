import test from "node:test";
import assert from "node:assert/strict";
import jwt from "jsonwebtoken";
import { signAccessToken, verifyAccessToken, verifyGoogleTakeoverToken } from "./jwt";

process.env.JWT_SECRET = "unit-test-secret";

test("accepts tokens this API signs and refuses any other algorithm", () => {
  assert.deepEqual(verifyAccessToken(signAccessToken({ userId: "u1", tokenVersion: 3 })), {
    userId: "u1",
    tokenVersion: 3,
  });
  const hs512 = jwt.sign({ tv: 3, purpose: "google_takeover" }, "unit-test-secret", {
    subject: "u1",
    algorithm: "HS512",
  });
  const unsigned = jwt.sign({ tv: 3 }, "", { subject: "u1", algorithm: "none" });
  assert.throws(() => verifyAccessToken(hs512), /invalid algorithm/);
  assert.throws(() => verifyGoogleTakeoverToken(hs512), /invalid algorithm/);
  assert.throws(() => verifyAccessToken(unsigned));
});
