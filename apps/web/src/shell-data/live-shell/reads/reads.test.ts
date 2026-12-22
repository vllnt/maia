import { Option } from "effect";
import { describe, expect, it } from "vitest";

import { FAULT_MESSAGES } from "../../../connection";
import type { Route } from "../../../preview-shell";
import { entryOf } from "../../../testing/session-fixtures";
import type { LiveSnapshot } from "../..";

import {
  failureOf,
  heldBack,
  statusOf,
  transcribedOf,
  transcriptPaceOf,
  unreachableOf,
} from "./reads";

const workspaceId = "workspace_one";

const sessionRoute = (sessionId: string): Route => ({
  kind: "session",
  projectId: "project_one",
  sessionId,
  workspaceId,
});

const live: LiveSnapshot = {
  byProject: new Map([
    [
      "project_one",
      [
        entryOf({
          executor: { connectionId: "connection_one", kind: "claude-code" },
          id: "session_adopted",
          latestTurnId: "turn_one",
        }),
        entryOf({ id: "session_new" }),
      ],
    ],
  ]),
  projects: [{ id: "project_one", name: "One" }],
  readAt: 0,
};

describe("statusOf", () => {
  it("puts the sign-in first, then whether the Node answered or failed", () => {
    expect(statusOf("starting", true, false)).toBe("starting");
    expect(statusOf("signed-out", true, false)).toBe("signed-out");
    expect(statusOf("signed-in", true, true)).toBe("ready");
    expect(statusOf("signed-in", false, true)).toBe("failed");
    expect(statusOf("signed-in", false, false)).toBe("loading");
  });
});

/** A Retry the test tells apart by its identity. */
const retry = () => {
  // Nothing reads again in a test.
};

describe("failureOf", () => {
  it("names a failed read's fault with the Retry it was given, and nothing otherwise", () => {
    expect(failureOf({ fault: "offline", status: "failed" }, retry)).toEqual({
      retry,
      text: FAULT_MESSAGES.offline,
    });
    expect(failureOf({ status: "loading" }, retry)).toBeUndefined();
    expect(
      failureOf({ refreshFault: "offline", status: "ready", value: 1 }, retry),
    ).toBeUndefined();
  });
});

describe("transcriptPaceOf and heldBack", () => {
  it("follows the open Session's items, and reads nothing again with no Session", () => {
    expect(transcriptPaceOf()).toEqual({});
    const pace = transcriptPaceOf("session_one");
    expect(pace).toMatchObject({ retry: "3 seconds", unsettled: heldBack });
  });

  it("reads again while the Node held the transcript back", () => {
    expect(heldBack(Option.some({ fault: "busy" }))).toBe(true);
    expect(heldBack(Option.some({}))).toBe(false);
    expect(heldBack(Option.none())).toBe(false);
  });

  it.each(["busy", "failed", "offline"] as const)(
    "reads again for a %s transcript (D-398)",
    (fault) => {
      expect(heldBack(Option.some({ fault }))).toBe(true);
    },
  );

  it.each(["denied", "full", "unavailable"] as const)(
    "holds a %s transcript until a change (D-398)",
    (fault) => {
      expect(heldBack(Option.some({ fault }))).toBe(false);
    },
  );
});

describe("transcribedOf", () => {
  it("names the route's Session, whether it holds a history and whether Find can read one", () => {
    expect(transcribedOf(sessionRoute("session_adopted"), live)).toEqual({
      findable: true,
      history: true,
      id: "session_adopted",
    });
    expect(transcribedOf(sessionRoute("session_new"), live)).toEqual({
      findable: false,
      history: false,
      id: "session_new",
    });
  });

  it("names nothing before the snapshot or off a conversation", () => {
    expect(transcribedOf(sessionRoute("session_adopted"))).toBeUndefined();
    expect(
      transcribedOf({ kind: "workspace", workspaceId }, live),
    ).toBeUndefined();
  });
});

describe("unreachableOf", () => {
  it("says the Node stopped answering while the snapshot keeps its last answer, never for a busy Node or a first read that failed", () => {
    expect(
      unreachableOf({ refreshFault: "offline", status: "ready", value: live }),
    ).toBe(true);
    expect(
      unreachableOf({ refreshFault: "busy", status: "ready", value: live }),
    ).toBe(false);
    expect(unreachableOf({ status: "ready", value: live })).toBe(false);
    expect(unreachableOf({ fault: "offline", status: "failed" })).toBe(false);
  });
});
