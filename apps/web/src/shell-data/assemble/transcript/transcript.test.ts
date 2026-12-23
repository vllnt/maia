import { describe, expect, it } from "vitest";

import { heldThroughBusy, type ReadTranscript } from "./transcript";

const HELD: ReadTranscript = {
  messages: [{ index: 0, role: "user", text: "Fix it", truncated: false }],
  running: true,
  sessionId: "session_one",
};

describe("heldThroughBusy", () => {
  it("keeps the transcript the page shows through a busy read, marked busy", () => {
    expect(heldThroughBusy(HELD, "session_one")).toEqual({
      ...HELD,
      fault: "busy",
    });
  });

  it("shows another Session's busy read as empty and busy, never with the last one's messages", () => {
    expect(heldThroughBusy(HELD, "session_two")).toEqual({
      fault: "busy",
      messages: [],
      notYetRead: true,
      running: false,
      sessionId: "session_two",
    });
    expect(heldThroughBusy(undefined, "session_one").messages).toEqual([]);
  });
});
