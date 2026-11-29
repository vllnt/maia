import { describe, expect, it } from "vitest";

import { decodeChoice, encodeChoice } from "./remember";
import type { PickerOffer } from "./rules";

const OFFER: PickerOffer = {
  executors: [
    {
      efforts: ["low", "medium"],
      glyph: "alpha",
      id: "exec-one",
      label: "Executor One",
      models: ["model-a"],
      permissions: ["plan"],
    },
    {
      efforts: [],
      glyph: "beta",
      id: "exec-two",
      label: "Executor Two",
      models: [],
      unavailable: "Signed out",
    },
  ],
  worktrees: true,
};

describe("the remembered choice", () => {
  it("round-trips the protocol values, but never a host permission mode", () => {
    const choice = {
      effort: "low",
      executor: "exec-one",
      model: "model-a",
    };
    expect(
      decodeChoice(encodeChoice({ ...choice, permission: "plan" }), OFFER),
    ).toEqual(choice);
  });

  it("drops a permission mode stored before host consent covered one Session only", () => {
    const stored = JSON.stringify({ executor: "exec-one", permission: "plan" });
    expect(decodeChoice(stored, OFFER)).toEqual({ executor: "exec-one" });
    expect(decodeChoice(stored, OFFER)?.permission).toBeUndefined();
  });

  it("keeps a worktree's base but never its branch, which the Node refuses twice", () => {
    const stored = encodeChoice({
      baseRef: "main",
      branch: "maia/fix-login",
      checkout: "worktree",
      executor: "exec-one",
    });
    expect(decodeChoice(stored, OFFER)).toEqual({
      baseRef: "main",
      checkout: "worktree",
      executor: "exec-one",
    });
    expect(decodeChoice(stored, { ...OFFER, worktrees: false })).toEqual({
      executor: "exec-one",
    });
  });

  it("drops values the executor no longer offers", () => {
    const stored = encodeChoice({
      effort: "ultra",
      executor: "exec-one",
      machine: "gone",
      model: "model-z",
    });
    expect(decodeChoice(stored, OFFER)).toEqual({ executor: "exec-one" });
  });

  it("gives none for an executor that cannot start now, or unreadable text", () => {
    expect(
      decodeChoice(encodeChoice({ executor: "exec-two" }), OFFER),
    ).toBeUndefined();
    expect(
      decodeChoice(encodeChoice({ executor: "gone" }), OFFER),
    ).toBeUndefined();
    expect(decodeChoice("{", OFFER)).toBeUndefined();
    expect(decodeChoice(undefined, OFFER)).toBeUndefined();
  });
});
