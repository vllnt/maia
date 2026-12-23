import { describe, expect, it } from "vitest";

import {
  EVENT_CURSOR_PREFIX,
  EVENT_KIND_PATTERN,
  EVENT_SCHEMA_VERSION,
  FEDERATED_EVENT_CURSOR_PREFIX,
  MAX_EVENT_PAYLOAD_BYTES,
  MAX_EVENTS_READ_KINDS,
  MAX_EVENTS_READ_LIMIT,
  MAX_EVENTS_READ_PAGE_BYTES,
  SESSION_SETUP_SUBJECT_TYPE,
  SESSION_TEARDOWN_EVENT_VERSION,
  SESSION_TEARDOWN_REASON_CODES,
  SESSION_TEARDOWN_SUBJECT_TYPE,
} from "./format.js";

describe("event kind pattern", () => {
  it("accepts a source and one to four more lowercase segments", () => {
    ["session.created", "session.setup.completed", "a.b.c.d.e"].forEach(
      (kind) => {
        expect(EVENT_KIND_PATTERN.test(kind)).toBe(true);
      },
    );
  });

  it("refuses a lone segment, an uppercase letter, an empty segment or six segments", () => {
    ["session", "Session.created", "a..b", ".a.b", "a.b.c.d.e.f"].forEach(
      (kind) => {
        expect(EVENT_KIND_PATTERN.test(kind)).toBe(false);
      },
    );
  });
});

describe("event cursors and pages", () => {
  it("tells a local cursor from a federated one by its prefix", () => {
    expect(EVENT_CURSOR_PREFIX).toBe("ev1.");
    expect(FEDERATED_EVENT_CURSOR_PREFIX).toBe("evf1.");
    expect(FEDERATED_EVENT_CURSOR_PREFIX.startsWith(EVENT_CURSOR_PREFIX)).toBe(
      false,
    );
    expect(EVENT_CURSOR_PREFIX.startsWith(FEDERATED_EVENT_CURSOR_PREFIX)).toBe(
      false,
    );
  });

  it("keeps a payload inside a page and a page under the frame cap", () => {
    expect(MAX_EVENT_PAYLOAD_BYTES).toBeLessThanOrEqual(
      MAX_EVENTS_READ_PAGE_BYTES,
    );
    expect(MAX_EVENTS_READ_PAGE_BYTES).toBeLessThan(256 * 1024);
    expect(MAX_EVENTS_READ_LIMIT).toBeGreaterThan(0);
    expect(MAX_EVENTS_READ_KINDS).toBeGreaterThan(0);
  });

  it("versions the event schema", () => {
    expect(EVENT_SCHEMA_VERSION).toBe("maia.event.v2");
  });
});

describe("session setup and teardown events", () => {
  it("names a different subject kind for each", () => {
    expect(SESSION_SETUP_SUBJECT_TYPE).not.toBe(SESSION_TEARDOWN_SUBJECT_TYPE);
  });

  it("lists each teardown reason code once, at the version that carries a reason", () => {
    expect(SESSION_TEARDOWN_EVENT_VERSION).toBe(2);
    expect(new Set(SESSION_TEARDOWN_REASON_CODES).size).toBe(
      SESSION_TEARDOWN_REASON_CODES.length,
    );
    expect(SESSION_TEARDOWN_REASON_CODES).toContain("unconfirmed");
  });
});
