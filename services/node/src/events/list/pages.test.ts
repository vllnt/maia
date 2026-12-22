import { describe, expect, it } from "vitest";

import { decodeKindEvent, validateEventPage } from "./pages.js";
import { MAX_EVENT_PAGE_SIZE } from "./rows.js";

describe("validateEventPage", () => {
  it("accepts a decimal cursor and a limit within the page size", () => {
    expect(() => {
      validateEventPage({ afterCursor: "0", limit: 1 });
      validateEventPage({ afterCursor: "42", limit: MAX_EVENT_PAGE_SIZE });
    }).not.toThrow();
  });

  it.each(["", "-1", "01", "1.5", "abc"])(
    "refuses the cursor %j",
    (afterCursor) => {
      expect(() => {
        validateEventPage({ afterCursor, limit: 1 });
      }).toThrow("The event cursor or page limit is invalid.");
    },
  );

  it.each([0, -1, 1.5, MAX_EVENT_PAGE_SIZE + 1, Number.NaN])(
    "refuses the limit %s",
    (limit) => {
      expect(() => {
        validateEventPage({ afterCursor: "0", limit });
      }).toThrow("The event cursor or page limit is invalid.");
    },
  );
});

describe("decodeKindEvent", () => {
  it("decodes the four fields of a kind event", () => {
    const event = {
      eventId: "event_1",
      payloadSessionId: "",
      recordedAt: "2026-01-01T00:00:00.000Z",
      subjectId: "approval_1",
    };
    expect(decodeKindEvent(event)).toEqual(event);
  });

  it("refuses a row that lacks the subject", () => {
    expect(() =>
      decodeKindEvent({ eventId: "event_1", payloadSessionId: "" }),
    ).toThrow();
  });
});
