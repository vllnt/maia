import { Effect, Layer } from "effect";
import { describe, expect, it } from "vitest";

import { Connection, makeConnection } from "../../connection";
import type { Route } from "../../preview-shell";
import { fakePage, sessionRecord, succeeded } from "../../testing/fake-page";
import { entryOf } from "../../testing/session-fixtures";
import { agentRecordOf, routineOf } from "../testing/records";

import { missingOf, readOpened, withOpened } from "./opened";

import type { LiveSnapshot } from "..";

/** A Project whose list held its first 100 Sessions, as `session.list` pages them. */
const firstPage = Array.from({ length: 100 }, (_, index) =>
  entryOf({ id: `session_${String(index)}`, projectId: "project_one" }),
);

const live: LiveSnapshot = {
  agents: [agentRecordOf()],
  byProject: new Map([["project_one", firstPage]]),
  projects: [{ id: "project_one", name: "One" }],
  readAt: 0,
  routines: [routineOf({ at: "2026-12-01T06:00:00.000Z" })],
};

const sessionRoute = (sessionId: string): Route => ({
  kind: "session",
  projectId: "project_one",
  sessionId,
  workspaceId: "default",
});

describe("a record its own link names", () => {
  it("is missing when the snapshot's lists lack it, and only then", () => {
    expect(missingOf(sessionRoute("session_105"), live)).toStrictEqual({
      id: "session_105",
      kind: "session",
    });
    expect(missingOf(sessionRoute("session_3"), live)).toBeUndefined();
    expect(
      missingOf(
        { agentId: "agent_far", kind: "agent", workspaceId: "default" },
        live,
      ),
    ).toStrictEqual({ id: "agent_far", kind: "agent" });
    expect(
      missingOf(
        {
          kind: "routine",
          routineId: "routine_nightly",
          workspaceId: "default",
        },
        live,
      ),
    ).toBeUndefined();
    expect(
      missingOf({ kind: "goals", workspaceId: "default" }, live),
    ).toBeUndefined();
  });

  it("reads a Session past the first page by its id, so its link reaches it", async () => {
    const page = fakePage((sent) =>
      succeeded(sent, {
        method: "session.show",
        session: sessionRecord("session_105", { title: "Past the page" }),
      }),
    );
    const route = sessionRoute("session_105");
    const missing = missingOf(route, live);
    if (missing === undefined) throw new Error("The Session is listed.");
    const opened = await Effect.runPromise(
      readOpened(missing).pipe(
        Effect.provide(
          Layer.succeed(Connection, makeConnection(page.platform)),
        ),
      ),
    );
    expect(page.sent[0]?.body).toContain('"method":"session.show"');
    expect(page.sent[0]?.body).toContain('"sessionId":"session_105"');
    const reached = withOpened(live, opened)
      .byProject.get("project_one")
      ?.find(({ session }) => session.id === "session_105");
    expect(reached?.session.title).toBe("Past the page");
    expect(missingOf(route, withOpened(live, opened))).toBeUndefined();
  });

  it("adds an Agent or a Routine read by its id to its list once", () => {
    const agent = agentRecordOf({ name: "Far" });
    const far = { ...agent, id: "agent_far" };
    const withAgent = withOpened(live, { agent: far, kind: "agent" });
    expect(withAgent.agents?.map(({ id }) => id)).toStrictEqual([
      "agent_triage",
      "agent_far",
    ]);
    expect(withOpened(withAgent, { agent: far, kind: "agent" })).toBe(
      withAgent,
    );
    const routine = routineOf(
      { at: "2026-12-01T06:00:00.000Z" },
      { id: "routine_far" },
    );
    expect(
      withOpened(live, { kind: "routine", routine }).routines?.map(
        ({ id }) => id,
      ),
    ).toStrictEqual(["routine_nightly", "routine_far"]);
  });

  it("leaves out a record of a Project the snapshot does not hold", () => {
    const stray = entryOf({ id: "session_stray", projectId: "project_gone" });
    expect(withOpened(live, { entry: stray, kind: "session" })).toBe(live);
  });
});
