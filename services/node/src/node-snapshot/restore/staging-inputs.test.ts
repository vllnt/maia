import { describe, expect, it } from "vitest";

import { conflict } from "./results.js";
import { digestMismatch } from "./staging-inputs.js";

describe("conflict", () => {
  it("is a storage conflict that carries the message", () => {
    const error = conflict("The snapshot changed.");
    expect(error.code).toBe("storage_conflict");
    expect(error.message).toBe("The snapshot changed.");
  });
});

describe("digestMismatch", () => {
  it("is corruption that names both digests and asks for a new preview", () => {
    const error = digestMismatch("sha256:aaa", "sha256:bbb");
    expect(error.code).toBe("storage_corrupt");
    expect(error.message).toContain("sha256:aaa");
    expect(error.message).toContain("sha256:bbb");
    expect(error.message).toContain("Preview the restore again.");
  });
});
