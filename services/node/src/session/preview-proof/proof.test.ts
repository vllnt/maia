import { describe, expect, it } from "vitest";

import { makePreviewProofs } from "./proof.js";

const key = new Uint8Array(32).fill(7);

describe("Preview proofs", () => {
  it("accepts the proof sealed for a binding and no other", () => {
    const proofs = makePreviewProofs(key);
    const proof = proofs.seal("binding-a");
    expect(proof).toMatch(/^[A-Za-z0-9_-]{43}$/u);
    expect(proofs.matches("binding-a", proof)).toBe(true);
    expect(proofs.matches("binding-b", proof)).toBe(false);
    expect(proofs.matches("binding-a", "short")).toBe(false);
  });

  it("refuses a proof sealed with another key, as after a restart", () => {
    const proof = makePreviewProofs(key).seal("binding-a");
    expect(makePreviewProofs().matches("binding-a", proof)).toBe(false);
  });
});
