import { describe, expect, it } from "vitest";

import { keptAfter, shownOf } from "./kept";

describe("what a review pane shows", () => {
  it("shows the read's value once it answers", () => {
    expect(shownOf({ status: "ready", value: "new" }, "old")).toBe("new");
  });

  it("shows the last value while a new set of ids reads for the first time", () => {
    expect(shownOf({ status: "loading" }, "old")).toBe("old");
  });

  it("shows nothing when the read fails, never the previous ids' answer", () => {
    expect(shownOf({ fault: "denied", status: "failed" }, "old")).toBe(
      undefined,
    );
    expect(shownOf({ fault: "offline", status: "failed" }, "old")).toBe(
      undefined,
    );
  });
});

describe("what a review pane keeps", () => {
  it("keeps the read's value once it answers, and the same value while a read loads", () => {
    expect(keptAfter({ status: "ready", value: "new" }, "old")).toBe("new");
    expect(keptAfter({ status: "loading" }, "old")).toBe("old");
  });

  it("forgets the kept value once a read fails, so the next ids' first read shows none of it", () => {
    const afterRefusal = keptAfter(
      { fault: "denied", status: "failed" },
      "refused",
    );
    expect(afterRefusal).toBe(undefined);
    expect(shownOf({ status: "loading" }, afterRefusal)).toBe(undefined);
  });
});
