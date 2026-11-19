import { describe, expect, it } from "vitest";

import { makeSwitchProofs } from "./proof.js";

const key = new Uint8Array(32).fill(7);

describe("Session switch proofs", () => {
  it("accepts the proof sealed for a binding and no other", () => {
    const proofs = makeSwitchProofs(key);
    const proof = proofs.seal("binding-a");
    expect(proof).toMatch(/^[A-Za-z0-9_-]{43}$/u);
    expect(proofs.matches("binding-a", proof)).toBe(true);
    expect(proofs.matches("binding-b", proof)).toBe(false);
    expect(proofs.matches("binding-a", "short")).toBe(false);
  });

  it("refuses a proof sealed with another key, as after a restart", () => {
    const proof = makeSwitchProofs(key).seal("binding-a");
    expect(makeSwitchProofs().matches("binding-a", proof)).toBe(false);
  });
});
