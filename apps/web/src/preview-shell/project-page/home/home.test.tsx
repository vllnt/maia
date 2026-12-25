import { INBOX_SCHEMA_VERSION } from "@maiaos/protocol";
import { describe, expect, it } from "vitest";

import {
  agoOf,
  authorOf,
  liveRowsOf,
  type PageRead,
  refusalText,
} from "../model";

import {
  AGENT,
  AT,
  GOALS,
  HOME,
  markupOf,
  NOW,
  PERSON,
  READY,
  REBUILT,
} from "./testing/home-page";

/** One Inbox item of each shape a Page's Inbox block names. */
const INBOX_ITEM = {
  createdAt: AT,
  principalId: "person_owner",
  revision: "1",
  schemaVersion: INBOX_SCHEMA_VERSION,
  state: "open",
  updatedAt: AT,
} as const;

const INBOX_ITEMS = [
  {
    ...INBOX_ITEM,
    itemId: "inbox_1",
    kind: "finished_session",
    sessionId: "session_listed",
  },
  {
    ...INBOX_ITEM,
    itemId: "inbox_2",
    kind: "finished_session",
    sessionId: "session_gone",
    snoozedUntil: AT,
    state: "snoozed",
  },
  {
    ...INBOX_ITEM,
    itemId: "inbox_3",
    kind: "must_read",
    sessionId: "session_listed",
    title: "Release notes",
  },
  {
    ...INBOX_ITEM,
    itemId: "inbox_4",
    kind: "secret_request",
    secretName: "DEPLOY_KEY",
    sessionId: "session_gone",
  },
  {
    ...INBOX_ITEM,
    botName: "Triage bot",
    itemId: "inbox_5",
    kind: "confirmation",
  },
] as const;

describe("a Page's Inbox block", () => {
  it("names each Inbox item by who it comes from and what it asks, never by its raw kind", () => {
    const titles = new Map([["session_listed", "Fix the sync retry"]]);
    const rows = liveRowsOf(
      { items: INBOX_ITEMS, method: "inbox.list" },
      (id) => titles.get(id),
    );
    expect(rows).toEqual([
      { key: "inbox_1", label: "Fix the sync retry finished", state: "Open" },
      { key: "inbox_2", label: "A Session finished", state: "Snoozed" },
      {
        key: "inbox_3",
        label: "Fix the sync retry wants you to read: Release notes",
        state: "Open",
      },
      {
        key: "inbox_4",
        label: "A Session asks for the secret DEPLOY_KEY",
        state: "Open",
      },
      {
        key: "inbox_5",
        label: "Triage bot wants you to confirm a change",
        state: "Open",
      },
    ]);
    expect(rows.map(({ label }) => label).join(" ")).not.toMatch(
      /finished_session|must_read|secret_request|confirmation/u,
    );
  });
});

describe("the Page words", () => {
  it("reads every bound read's rows in the same three columns", () => {
    expect(liveRowsOf(GOALS)).toEqual([
      {
        detail: "1/2 done",
        key: "session_keeper",
        label: "Ship the live blocks.",
        state: "active",
      },
    ]);
    expect(
      liveRowsOf({
        items: [],
        method: "routine.list",
      }),
    ).toEqual([]);
    expect(refusalText("frame_invalid")).toMatch(/another Project/u);
    expect(refusalText("internal_error")).toBe("Maia could not read it.");
    expect(refusalText("deadline_exceeded")).toMatch(/took too long/u);
    expect(refusalText("command_not_implemented")).toMatch(
      /not yet for a person/u,
    );
  });

  it("names the author by the name the Node gives, even for a Session the frame does not list", () => {
    expect(
      authorOf(
        { ...AGENT, name: "Release notes via routine Nightly digest" },
        "An older title the frame still lists",
      ),
    ).toBe("Release notes via routine Nightly digest");
    const read: PageRead = {
      ...READY,
      view: {
        ...READY.view,
        page: {
          ...HOME,
          updatedBy: { ...AGENT, name: "Release notes keeper" },
        },
      },
    };
    expect(markupOf(read)).toMatch(
      /last changed by <span class="inline-block" data-author="session_keeper" title="session_keeper">Release notes keeper<\/span>/u,
    );
  });

  it("names a known Session by its title, else its Agent, else the Node or a person, never by its id", () => {
    expect(authorOf(AGENT, "Rebuild the dashboard")).toBe(
      "Rebuild the dashboard",
    );
    expect(authorOf(AGENT)).toBe("Agent Triage");
    expect(
      authorOf({ principal: PERSON.principal, sessionId: "session_x" }),
    ).toBe("A Session");
    expect(authorOf(PERSON, "A title without a Session")).toBe("A person");
    expect(authorOf({ principal: { id: "node", kind: "node" } })).toBe("Maia");
    expect(authorOf(PERSON)).toBe("A person");
  });

  it("says how long ago in minutes, hours or days, and nothing without a clock", () => {
    expect(agoOf(REBUILT, NOW)).toBe("5 min ago");
    expect(agoOf("2026-12-05T10:19:30.000Z", NOW)).toBe("under a minute ago");
    expect(agoOf("2026-12-05T07:20:00.000Z", NOW)).toBe("3 h ago");
    expect(agoOf("2026-12-01T10:20:00.000Z", NOW)).toBe("4 d ago");
    expect(agoOf(REBUILT)).toBe("");
    expect(agoOf("not a time", NOW)).toBe("");
  });
});
