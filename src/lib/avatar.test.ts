import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { profilePhotoUrlSchema } from "./avatar";

describe("profilePhotoUrlSchema", () => {
  it("accepts internal avatar:<icon>:<color> presets", () => {
    for (const preset of [
      "avatar:initials:indigo",
      "avatar:stethoscope:teal",
      "avatar:dna:violet",
      "avatar:heart:rose",
      "avatar:book:amber",
      "avatar:microscope:blue",
      "avatar:brain:emerald",
      "avatar:graduation:slate",
    ]) {
      assert.equal(profilePhotoUrlSchema.parse(preset), preset);
    }
  });

  it("accepts https:// URLs and null/undefined", () => {
    assert.equal(
      profilePhotoUrlSchema.parse("https://example.com/photo.png"),
      "https://example.com/photo.png",
    );
    assert.equal(profilePhotoUrlSchema.parse(null), null);
    assert.equal(profilePhotoUrlSchema.parse(undefined), undefined);
  });

  it("rejects http://, javascript:, data:, and malformed avatar tokens", () => {
    for (const bad of [
      "http://example.com/photo.png",
      "javascript:alert(1)",
      "data:image/svg+xml;base64,PHN2Zz4=",
      "avatar:stethoscope",
      "avatar:UPPER:indigo",
      "avatar:icon:color:extra",
      "",
    ]) {
      assert.throws(() => profilePhotoUrlSchema.parse(bad));
    }
  });
});
