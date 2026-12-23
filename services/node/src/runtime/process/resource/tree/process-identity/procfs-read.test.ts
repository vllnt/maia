import { describe, expect, it } from "vitest";

import { makeProcfsReadState } from "./procfs-read.js";

describe("makeProcfsReadState", () => {
  it("starts with nothing started, cancelled or closed", () => {
    expect(makeProcfsReadState()).toEqual({
      cancelled: false,
      closeStarted: false,
      started: false,
    });
  });

  it("gives each read its own state", () => {
    expect(makeProcfsReadState()).not.toBe(makeProcfsReadState());
  });
});
