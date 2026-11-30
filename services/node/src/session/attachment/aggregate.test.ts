import { describe, expect, it } from "vitest";

import { sessionAttachmentAggregate } from "./aggregate.js";

describe("Session attachment aggregate", () => {
  it("keeps the name journaled claim events already carry, one history per Session", () => {
    expect(sessionAttachmentAggregate("session-1")).toEqual({
      aggregateId: "session-1",
      aggregateType: "session-attachment",
    });
  });
});
