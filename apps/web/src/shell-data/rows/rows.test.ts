import { EXECUTOR_IDS, type Session } from "@maiaos/sdk";
import { describe, expect, it } from "vitest";

import { groupOf } from "../../preview-shell";
import { bucketOf, type SessionAttention } from "../../session-state";
import { entriesOf } from "../../sessions";
import { entryOf, FIXTURE_AT } from "../../testing/session-fixtures";

import {
  glyphOf,
  PAUSED_REASON,
  RECOVERING,
  resultLineOf,
  runningChildrenOf,
  sessionRowOf,
  statusLineOf,
  viewStatusOf,
  whenText,
  withRunningChildren,
} from "./rows";

const NOW = Date.parse(FIXTURE_AT);
const MINUTE = 60_000;
const at = (ago: number) => new Date(NOW - ago).toISOString();

type Status = NonNullable<Session["status"]>;

const STATUSES: readonly Status[] = [
  "approval",
  "compacting",
  "done",
  "ended",
  "error",
  "idle",
  "question",
  "rate_limited",
  "starting",
  "unknown",
  "working",
];

const ATTENTION: readonly (SessionAttention | undefined)[] = [
  undefined,
  "approval_pending",
  "failed",
  "question",
  "settled_unreviewed",
  "stalled",
  "turn_failed",
];

const GROUP_OF_BUCKET = {
  done: "done",
  idle: "idle",
  needsYou: "needs-you",
  working: "working",
} as const;

describe("viewStatusOf", () => {
  it("lands every status and attention pair in the section Threads gives it", () => {
    STATUSES.forEach((status) => {
      ATTENTION.forEach((attention) => {
        const entry = entryOf({ status }, attention);
        expect(groupOf(viewStatusOf(entry))).toBe(
          GROUP_OF_BUCKET[bucketOf(entry)],
        );
      });
    });
  });

  it("marks a question as needs-you and an error as failed, never unread", () => {
    expect(viewStatusOf(entryOf({ status: "question" }))).toBe("needs-you");
    expect(viewStatusOf(entryOf({ status: "error" }))).toBe("failed");
    expect(viewStatusOf(entryOf({ status: "working" }))).toBe("running");
    expect(viewStatusOf(entryOf({ status: "ended" }))).toBe("done");
    STATUSES.forEach((status) => {
      expect(viewStatusOf(entryOf({ status }))).not.toBe("unread");
    });
  });
});

describe("statusLineOf", () => {
  it("names a usage pause as the reference does", () => {
    expect(statusLineOf(entryOf({ status: "rate_limited" }))).toBe(
      PAUSED_REASON,
    );
  });

  it("says why a Session needs you and what a working one does", () => {
    expect(statusLineOf(entryOf({ status: "approval" }))).toBe(
      "Approval needed",
    );
    expect(
      statusLineOf(
        entryOf({
          failure: {
            code: "worker_start_failed",
            message: "The harness crashed.",
          },
          state: "failed",
          status: "error",
        }),
      ),
    ).toBe("Failed");
    expect(statusLineOf(entryOf({ status: "compacting" }))).toBe(
      "Compacting context",
    );
    expect(statusLineOf(entryOf({ status: "working" }))).toBe("Working");
    expect(statusLineOf(entryOf({ status: "idle" }))).toBe("Ready");
    expect(statusLineOf(entryOf({ status: "done" }))).toBe("");
  });

  it("names a Session the Node recovers apart from one that starts", () => {
    expect(
      statusLineOf(entryOf({ state: "recovering", status: "starting" })),
    ).toBe(RECOVERING);
    expect(
      statusLineOf(entryOf({ state: "starting", status: "starting" })),
    ).toBe("Starting");
    expect(
      statusLineOf(
        entryOf({
          recovery: { code: "recovery_exhausted", message: "Gave up." },
          state: "recovering",
          status: "starting",
        }),
      ),
    ).toBe("Recovery stopped");
  });
});

describe("whenText", () => {
  it("counts back within a week and gives the UTC date after", () => {
    expect(whenText(at(56 * MINUTE), NOW)).toBe("56m ago");
    expect(whenText(at(10_000), NOW)).toBe("just now");
    expect(whenText("2026-11-01T23:30:00.000Z", NOW)).toBe("11/01/2026");
    expect(whenText("not an instant", NOW)).toBe("");
  });
});

describe("resultLineOf", () => {
  it("keeps the first non-empty line, trimmed", () => {
    expect(resultLineOf("\n  Heard: ship it  \nmore")).toBe("Heard: ship it");
    expect(resultLineOf()).toBe("");
  });
});

describe("glyphOf", () => {
  it("draws each vendor executor and one glyph for every other", () => {
    expect(glyphOf(EXECUTOR_IDS.claudeCode)).toBe("alpha");
    expect(glyphOf(EXECUTOR_IDS.codex)).toBe("beta");
    expect(glyphOf(EXECUTOR_IDS.maiaAgent)).toBe("gamma");
    expect(glyphOf()).toBe("gamma");
  });
});

describe("sessionRowOf", () => {
  it("maps a listed Session to a row with the executor id passed through", () => {
    const row = sessionRowOf(
      entryOf({
        executor: { connectionId: "connection_one", kind: EXECUTOR_IDS.codex },
        id: "session_two",
        status: "done",
        title: "Fix the parser",
        updatedAt: at(19 * MINUTE),
      }),
      NOW,
      "Heard: fix",
    );
    expect(row).toEqual({
      age: "19m",
      executor: "beta",
      executorId: EXECUTOR_IDS.codex,
      id: "session_two",
      result: "Heard: fix",
      status: "done",
      statusLine: "",
      title: "Fix the parser",
      updatedAt: at(19 * MINUTE),
      when: "19m ago",
    });
  });

  it("names an untitled Session and keeps a result off running rows", () => {
    const row = sessionRowOf(entryOf({ status: "working" }), NOW, "ignored");
    expect(row.title).toBe("Untitled session");
    expect(row.result).toBe("");
    expect(row).not.toHaveProperty("executorId");
  });

  it("keeps a Node snooze active even if the viewer clock is past reset", () => {
    const resetAt = at(MINUTE);
    const row = sessionRowOf(
      entryOf({
        status: "rate_limited",
        usageLimit: {
          replayable: true,
          resetAt,
          snoozed: true,
          turnId: "turn_limited",
        },
      }),
      NOW,
    );
    expect(row.usageLimit).toEqual({
      canResume: true,
      resetAt,
      snoozed: true,
      turnId: "turn_limited",
    });
  });

  it("marks a pinned and an archived Session, and leaves the marks off the rest", () => {
    const row = sessionRowOf(
      entryOf({
        archivedAt: at(MINUTE),
        pinnedAt: at(2 * MINUTE),
        status: "done",
      }),
      NOW,
    );
    expect([row.archived, row.pinned]).toEqual([true, true]);
    const plain = sessionRowOf(entryOf({ status: "done" }), NOW);
    expect(plain).not.toHaveProperty("archived");
    expect(plain).not.toHaveProperty("pinned");
  });

  it("carries the person's unread mark and snooze, and leaves them off a read, awake Session", () => {
    const until = at(-MINUTE);
    const row = sessionRowOf(
      entryOf({ snoozedUntil: until, status: "idle", unread: true }),
      NOW,
    );
    expect([row.unread, row.snoozedUntil]).toEqual([true, until]);
    const read = sessionRowOf(entryOf({ status: "idle", unread: false }), NOW);
    expect(read).not.toHaveProperty("unread");
    expect(read).not.toHaveProperty("snoozedUntil");
  });

  it("summarises an idle row with its latest answer", () => {
    expect(
      sessionRowOf(entryOf({ status: "idle" }), NOW, "Heard: ship it").result,
    ).toBe("Heard: ship it");
  });
});

describe("a listed Session's goal and sub-agents", () => {
  it("carries the open goal the Node listed with the Session", () => {
    const [withGoal, without] = entriesOf({
      goals: [{ sessionId: "session_a", state: "paused", text: "Ship it." }],
      items: [
        entryOf({ id: "session_a", status: "idle" }).session,
        entryOf({ id: "session_b", status: "idle" }).session,
      ],
    });
    expect(withGoal?.goal).toEqual({ state: "paused", text: "Ship it." });
    expect(
      withGoal === undefined ? {} : sessionRowOf(withGoal, NOW).goal,
    ).toEqual({ state: "paused", text: "Ship it." });
    expect(
      without === undefined ? {} : sessionRowOf(without, NOW),
    ).not.toHaveProperty("goal");
  });

  it("counts each parent's children that work now, and no other", () => {
    const entries = [
      entryOf({ id: "parent", status: "idle" }),
      entryOf({ id: "a", parentSessionId: "parent", status: "working" }),
      entryOf({ id: "b", parentSessionId: "parent", status: "working" }),
      entryOf({ id: "c", parentSessionId: "parent", status: "done" }),
      entryOf({ id: "d", parentSessionId: "other", status: "idle" }),
    ];
    const counts = runningChildrenOf(entries);
    expect([...counts]).toEqual([["parent", 2]]);
    const [parent, child] = entries.map((entry) =>
      withRunningChildren(sessionRowOf(entry, NOW), counts),
    );
    expect(parent?.runningChildren).toBe(2);
    expect(child).not.toHaveProperty("runningChildren");
  });
});
