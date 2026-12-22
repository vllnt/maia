import { describe, expect, it } from "vitest";

import { contextOf, decodeTokenUsage, difference, subtract } from "./usage.js";

const breakdown = (inputTokens: number, outputTokens = 0) => ({
  cachedInputTokens: 0,
  inputTokens,
  outputTokens,
  reasoningOutputTokens: 0,
  totalTokens: inputTokens + outputTokens,
});

describe("subtract", () => {
  it("takes the last call's counts off the thread total", () => {
    expect(subtract(breakdown(30, 6), breakdown(10, 2))).toEqual(
      breakdown(20, 4),
    );
  });
});

describe("difference", () => {
  it("measures one count between two totals and never goes below zero", () => {
    expect(difference(breakdown(10), breakdown(25.4), "inputTokens")).toBe(15);
    expect(difference(breakdown(25), breakdown(10), "inputTokens")).toBe(0);
  });
});

describe("contextOf", () => {
  it("reports the last call's input against the window", () => {
    expect(contextOf(breakdown(1200), 8000)).toEqual({
      contextTokens: 1200,
      contextWindow: 8000,
    });
  });

  it("stays empty without a usable window", () => {
    const windows: readonly (null | number | undefined)[] = [
      undefined,
      JSON.parse("null"),
      0,
    ];
    windows.forEach((window) => {
      expect(contextOf(breakdown(1200), window)).toEqual({});
    });
  });
});

describe("decodeTokenUsage", () => {
  it("decodes a token usage notification and drops anything else", () => {
    const parameters = {
      tokenUsage: {
        last: breakdown(5),
        modelContextWindow: 100,
        total: breakdown(9),
      },
    };
    expect(decodeTokenUsage(parameters)?.tokenUsage.total).toEqual(
      breakdown(9),
    );
    expect(decodeTokenUsage({ tokenUsage: { last: breakdown(5) } })).toBe(
      undefined,
    );
  });
});
