import { describe, expect, it } from "vitest";

import { decodeEventId, encodeEventId, nextEventIdState } from "./event-id.js";

describe("event ids", () => {
  it("round-trips and sorts by time then random part", () => {
    const low = encodeEventId({ milliseconds: 5n, random: 9n });
    const high = encodeEventId({ milliseconds: 5n, random: 10n });
    const later = encodeEventId({ milliseconds: 6n, random: 0n });
    expect([later, high, low].sort()).toEqual([low, high, later]);
    expect(decodeEventId(high)).toEqual({ milliseconds: 5n, random: 10n });
    expect(low).toMatch(/^event_[0-7][0-9A-HJKMNP-TV-Z]{25}$/u);
  });

  it("rejects text that is not an event id", () => {
    expect(decodeEventId("event_8ZZZZZZZZZZZZZZZZZZZZZZZZZ")).toBeUndefined();
    expect(decodeEventId("evt_00000000000000000000000000")).toBeUndefined();
    expect(decodeEventId("")).toBeUndefined();
  });

  it("never goes backwards when the clock steps back or the random part is full", () => {
    const first = nextEventIdState(undefined, 100n, () => 7n);
    expect(first).toEqual({ milliseconds: 100n, random: 7n });
    expect(nextEventIdState(first, 99n)).toEqual({
      milliseconds: 100n,
      random: 8n,
    });
    expect(nextEventIdState(first, 101n, () => 1n)).toEqual({
      milliseconds: 101n,
      random: 1n,
    });
    const full = { milliseconds: 100n, random: (1n << 80n) - 1n };
    expect(nextEventIdState(full, 100n)).toEqual({
      milliseconds: 101n,
      random: 0n,
    });
  });
});
