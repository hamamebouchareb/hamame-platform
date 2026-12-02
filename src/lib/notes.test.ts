import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  createNoteSchema,
  listNotesQuerySchema,
  serializeNote,
  updateNoteSchema,
} from "../routes/notes.routes";

describe("notes routes schemas and serialization", () => {
  const qId = "11111111-1111-4111-8111-111111111111";
  const lId = "22222222-2222-4222-8222-222222222222";

  it("accepts optional questionId and lessonId filters in listNotesQuerySchema", () => {
    const parsed = listNotesQuerySchema.parse({
      questionId: qId,
      lessonId: lId,
      favoritesOnly: "true",
      tag: "important",
      q: "cardio",
    });
    assert.equal(parsed.questionId, qId);
    assert.equal(parsed.lessonId, lId);
    assert.equal(parsed.favoritesOnly, "true");
    assert.equal(parsed.tag, "important");
  });

  it("rejects non-UUID questionId/lessonId in listNotesQuerySchema", () => {
    assert.throws(() => listNotesQuerySchema.parse({ questionId: "not-a-uuid" }));
    assert.throws(() => listNotesQuerySchema.parse({ lessonId: "not-a-uuid" }));
  });

  it("trims bodyText and requires questionId or lessonId in createNoteSchema", () => {
    const ok = createNoteSchema.parse({ questionId: qId, bodyText: "  hello  " });
    assert.equal(ok.bodyText, "hello");
    assert.throws(() => createNoteSchema.parse({ questionId: qId, bodyText: "   " }));
    assert.throws(() => createNoteSchema.parse({ bodyText: "missing target" }));
  });

  it("requires at least one field in updateNoteSchema", () => {
    assert.throws(() => updateNoteSchema.parse({}));
    const ok = updateNoteSchema.parse({ bodyText: "  updated  ", isFavorite: true });
    assert.equal(ok.bodyText, "updated");
    assert.equal(ok.isFavorite, true);
  });

  it("serializes note with question label and lesson title consistently", () => {
    const now = new Date("2026-12-02T09:00:00Z");
    const serialized = serializeNote({
      id: "33333333-3333-4333-8333-333333333333",
      questionId: qId,
      lessonId: null,
      bodyText: "My note",
      tags: ["important"],
      isFavorite: true,
      createdAt: now,
      question: { id: qId, bodyRichtext: { text: "Quel est le diagnostic ?" } },
      lesson: null,
    });
    assert.deepEqual(serialized, {
      id: "33333333-3333-4333-8333-333333333333",
      questionId: qId,
      lessonId: null,
      bodyText: "My note",
      tags: ["important"],
      isFavorite: true,
      createdAt: now,
      question: { id: qId, label: "Quel est le diagnostic ?" },
      lesson: null,
    });
  });
});
