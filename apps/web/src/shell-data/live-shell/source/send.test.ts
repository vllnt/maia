import { Effect } from "effect";
import { describe, expect, it } from "vitest";

import type { Route } from "../../../preview-shell";
import type { SendOutcome } from "../../../preview-shell/conversation";
import { entryOf } from "../../../testing/session-fixtures";
import type { LiveSnapshot } from "../..";
import type { Sent } from "../../send";

import {
  afterSend,
  deliveryOf,
  refusedOf,
  routeAfter,
  sendWith,
  type StartedState,
} from "./send";
import { runningCommand } from "./testing/command";

const workspaceId = "workspace_one";

const live: LiveSnapshot = {
  byProject: new Map([["project_one", [entryOf()]]]),
  projects: [{ id: "project_one", name: "One" }],
  readAt: 0,
};

const onSession: Route = {
  kind: "session",
  projectId: "project_one",
  sessionId: "session_one",
  workspaceId,
};

const newSession: Route = {
  kind: "new-session",
  projectId: "project_one",
  workspaceId,
};

const NO_START: StartedState = {
  clear: () => {
    // Nothing started in the background.
  },
  set: () => {
    // Nothing starts in the background here.
  },
};

describe("deliveryOf", () => {
  it("tells the bubble how the Node took the message, and a start as a started turn", () => {
    expect(deliveryOf("queued")).toEqual({
      delivery: "queued",
      status: "accepted",
    });
    expect(deliveryOf({ delivery: "resuming", turnId: "turn_one" })).toEqual({
      delivery: "resuming",
      status: "accepted",
      turnId: "turn_one",
    });
    expect(deliveryOf({ sessionId: "session_two" })).toEqual({
      delivery: "started",
      status: "accepted",
    });
  });
});

describe("routeAfter", () => {
  it("opens the Session a New Session page started, and goes nowhere from any other page", () => {
    expect(routeAfter(newSession, { sessionId: "session_two" })).toEqual({
      kind: "session",
      projectId: "project_one",
      sessionId: "session_two",
      workspaceId,
    });
    expect(routeAfter(onSession, { sessionId: "session_two" })).toBeUndefined();
    expect(routeAfter(newSession, "queued")).toBeUndefined();
  });
});

describe("refusedOf", () => {
  it("tells a refusal in the Node's words, and its Retry runs the same write again", () => {
    const again = Effect.succeed<Sent>("queued");
    const runs: unknown[] = [];
    const run = (program: unknown) => {
      runs.push(program);
    };
    const outcome = refusedOf({ again, text: "Busy.", unanswered: true }, run);
    expect(outcome).toMatchObject({
      status: "failed",
      text: "Busy.",
      unanswered: true,
    });
    if (outcome.status === "failed") outcome.retry?.();
    expect(runs).toEqual([again]);
    expect(refusedOf({ again, text: "No." }, run)).not.toHaveProperty(
      "unanswered",
    );
  });
});

describe("afterSend", () => {
  it("reads the Node again, opens a Session a start in place began, and names one a background start began", () => {
    const page = runningCommand();
    const moved: string[] = [];
    const named: unknown[] = [];
    const parts = {
      ...page,
      live,
      replace: (href: string) => {
        moved.push(href);
      },
      started: {
        ...NO_START,
        set: (started: unknown) => {
          named.push(started);
        },
      },
    };
    afterSend(
      parts,
      newSession,
      "Ship it",
    )(false, { sessionId: "session_two" });
    afterSend(
      parts,
      newSession,
      "Ship it",
    )(true, { sessionId: "session_three" });
    afterSend(parts, onSession, "Ship it")(false, "queued");
    expect(page.refreshes()).toBe(3);
    expect(moved).toHaveLength(1);
    expect(moved[0]).toContain("session_two");
    expect(named).toEqual([
      {
        route: { ...newSession, kind: "session", sessionId: "session_three" },
        title: "Ship it",
      },
    ]);
  });
});

describe("sendWith", () => {
  it("sends nothing for blank text or a route that reaches no Session", () => {
    const page = runningCommand();
    const send = sendWith({
      ...page,
      live,
      replace: () => {
        // The page keeps its address.
      },
      started: NO_START,
    });
    expect(send?.(onSession, "   ")).toBe(false);
    expect(send?.({ kind: "workspace", workspaceId }, "Hello")).toBe(false);
    expect(page.sent).toEqual([]);
  });

  it("tells a refused message's caller the Node's words, and its Retry sends the same message again", async () => {
    const page = runningCommand();
    const outcomes: SendOutcome[] = [];
    const send = sendWith({
      ...page,
      live,
      replace: () => {
        // A refused message moves the page nowhere.
      },
      started: NO_START,
    });
    expect(
      send?.(onSession, "Hello", {
        onOutcome: (outcome) => outcomes.push(outcome),
      }),
    ).toBe(true);
    await page.settled();
    const [refusal] = outcomes;
    expect(refusal).toMatchObject({ status: "failed" });
    const sentBefore = page.sent.length;
    if (refusal?.status === "failed") refusal.retry?.();
    await page.settled();
    expect(page.sent.length).toBeGreaterThan(sentBefore);
    expect(page.refreshes()).toBe(0);
  });
});
