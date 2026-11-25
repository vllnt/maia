import { describe, expect, it } from "vitest";

import { previewProofBinding } from "./confirmation.js";

describe("Preview confirmation", () => {
  it("seals the digest with the instant the preview expires", () => {
    expect(previewProofBinding("abc", "2026-11-19T10:00:30.000Z")).toBe(
      "abc\n2026-11-19T10:00:30.000Z",
    );
  });

  it("seals the state a preview saw beside them", () => {
    expect(previewProofBinding("abc", "2026-11-19T10:00:30.000Z", "seen")).toBe(
      "abc\n2026-11-19T10:00:30.000Z\nseen",
    );
  });
});
