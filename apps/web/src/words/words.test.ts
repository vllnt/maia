import { describe, expect, it } from "vitest";

import {
  FAILED_VERB,
  hoverTextOf,
  RETIRED_WORDS,
  retiredWordOf,
  STATE_WORDS,
} from ".";

describe("one word per state", () => {
  it("names each state once, and the sentence form of Failed", () => {
    const words = Object.values(STATE_WORDS);
    expect(new Set(words).size).toBe(words.length);
    expect(STATE_WORDS.failed).toBe("Failed");
    expect(`Fix the flaky test ${FAILED_VERB}`).toBe(
      "Fix the flaky test failed",
    );
  });

  it("retires none of its own words", () => {
    expect(
      [...Object.values(STATE_WORDS), FAILED_VERB, "New Agent", "Workspace"]
        .map(retiredWordOf)
        .filter((found) => found !== undefined),
    ).toEqual([]);
  });

  it("finds a retired phrase anywhere and a retired label only as the whole, capitalised string", () => {
    expect(retiredWordOf("It stopped on an error at 9:00")?.use).toContain(
      "Failed",
    );
    expect(retiredWordOf("IDLE")?.use).toBe('"Ready"');
    expect(retiredWordOf("idle")).toBeUndefined();
    expect(retiredWordOf("The updater sits Idle today")).toBeUndefined();
    expect(retiredWordOf("  ")).toBeUndefined();
    expect(RETIRED_WORDS.every(({ use }) => use !== "")).toBe(true);
  });
});

describe("hoverTextOf", () => {
  it("keeps the whole line first, then the Node's own words under it", () => {
    expect(
      hoverTextOf(
        "Failed: the Node was busy",
        "The local Maia node is saturated.",
      ),
    ).toBe("Failed: the Node was busy\nThe local Maia node is saturated.");
  });

  it("is the line alone when the Node gave no words, or the same words", () => {
    expect(hoverTextOf("Failed: the Node was busy")).toBe(
      "Failed: the Node was busy",
    );
    expect(hoverTextOf("Merged.", "Merged.")).toBe("Merged.");
    expect(hoverTextOf("Merged.", "  ")).toBe("Merged.");
  });

  it("is the Node's words alone when the line is empty", () => {
    expect(hoverTextOf("", "The stand-in failed the turn.")).toBe(
      "The stand-in failed the turn.",
    );
  });
});
