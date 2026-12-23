import { describe, expect, it } from "vitest";

import { COPIED_FILE_MODE, invalidCopy, sameBytes } from "./folders.js";

describe("sameBytes", () => {
  it("is true only for the same bytes in the same order", () => {
    const bytes = new Uint8Array([1, 2, 3]);
    expect(sameBytes(bytes, new Uint8Array([1, 2, 3]))).toBe(true);
    expect(sameBytes(bytes, new Uint8Array([1, 2]))).toBe(false);
    expect(sameBytes(bytes, new Uint8Array([3, 2, 1]))).toBe(false);
  });
});

describe("invalidCopy", () => {
  it("names the file and the reason in an invalid configuration error", () => {
    const error = invalidCopy(".env", "a folder cannot be created.");
    expect(error.code).toBe("configuration_invalid");
    expect(error.message).toContain(".env");
    expect(error.message).toContain("a folder cannot be created.");
  });
});

describe("COPIED_FILE_MODE", () => {
  it("keeps a copied file private to its owner", () => {
    expect(COPIED_FILE_MODE).toBe(0o600);
  });
});
