import { Effect, Layer } from "effect";
import { constVoid } from "effect/Function";
import { describe, expect, it } from "vitest";

import { Connection, makeConnection } from "../../connection";
import type {
  PausePreview,
  ResumeOutcome,
  Route,
  SessionControl,
} from "../../preview-shell";
import { failedWith, fakePage } from "../../testing/fake-page";

import { controlPortOf, type Fork, NO_SESSION, type SessionOf } from "./port";

const ROUTE: Route = {
  kind: "session",
  projectId: "project_one",
  sessionId: "session_one",
  workspaceId: "workspace_one",
};

/** The snapshot holds no Session for the route yet. */
const NO_ROW = undefined;

const STOPPED = { id: "session_one", revision: "9", state: "stopped" };

/** A Node that refuses every request with `text`. */
const refusing = (text: string) =>
  fakePage((sent) =>
    failedWith(sent, { code: "storage_conflict", message: text }),
  );

/** A port over a Node, which counts the reads again it asks for. */
const portOn = (sessionOf: SessionOf, page = refusing("No.")) => {
  const refreshes: string[] = [];
  const fork: Fork = (program, onDone) => {
    void Effect.runPromise(
      program.pipe(
        Effect.provide(
          Layer.succeed(Connection, makeConnection(page.platform)),
        ),
      ),
    ).then(onDone);
    return constVoid;
  };
  const port = controlPortOf({
    fork,
    refresh: () => {
      refreshes.push("refresh");
    },
    sessionOf,
  });
  return { port, refreshes };
};

const heard = <TValue>(
  call: (onDone: (value: TValue) => void) => void,
): Promise<TValue> =>
  new Promise((resolve) => {
    call(resolve);
  });

/** What the port reads for the Session `sessionOf` gives. */
const readOf = (sessionOf: SessionOf) =>
  heard<SessionControl | undefined>((onRead) => {
    portOn(sessionOf).port.read(ROUTE, onRead);
  });

describe("controlPortOf", () => {
  it("answers at once for a route with no Session yet", async () => {
    const { port } = portOn(() => NO_ROW);
    expect(port.snapshotOf(ROUTE)).toBeUndefined();
    expect(
      await heard<SessionControl | undefined>((onRead) => {
        port.read(ROUTE, onRead);
      }),
    ).toBeUndefined();
    expect(
      await heard<PausePreview>((onPreview) => {
        port.pause(ROUTE, onPreview);
      }),
    ).toEqual(NO_SESSION);
    expect(
      await heard<ResumeOutcome>((onOutcome) => {
        port.resume(ROUTE, onOutcome);
      }),
    ).toEqual(NO_SESSION);
  });

  it("carries the Session's revision and reads a stopped Session as stopped", async () => {
    const { port } = portOn(() => STOPPED);
    expect(port.snapshotOf(ROUTE)).toEqual({
      revision: "9",
      sessionId: STOPPED.id,
      starting: false,
    });
    expect(
      await heard<SessionControl | undefined>((onRead) => {
        port.read(ROUTE, onRead);
      }),
    ).toEqual({ stopped: true });
  });

  it("carries the listed goal's state, which moves without the Session's revision", () => {
    const { port } = portOn(() => ({ ...STOPPED, goal: "active" }));
    expect(port.snapshotOf(ROUTE)).toEqual({
      goal: "active",
      revision: "9",
      sessionId: STOPPED.id,
      starting: false,
    });
  });

  it("carries the Node's stopping state", async () => {
    expect(await readOf(() => ({ ...STOPPED, state: "stopping" }))).toEqual({
      stopped: false,
      stopping: true,
    });
  });

  it("reads a Session the Node stopped recovering as stopped, so it offers Resume, and one that still retries as running", async () => {
    const recovering = { ...STOPPED, state: "recovering" };
    expect(
      await readOf(() => ({
        ...recovering,
        recovery: { code: "recovery_exhausted", message: "Gave up." },
      })),
    ).toEqual({ stopped: true });
    expect(await readOf(() => recovering)).toEqual({ stopped: false });
  });

  it.each(["starting", "recovering"])(
    "carries %s as a start in progress until the Node settles",
    (state) => {
      const { port } = portOn(() => ({ ...STOPPED, state }));
      expect(port.snapshotOf(ROUTE)).toEqual({
        revision: "9",
        sessionId: STOPPED.id,
        starting: true,
      });
    },
  );

  it("stops waiting when the Node exhausts recovery", () => {
    const { port } = portOn(() => ({
      ...STOPPED,
      recovery: { code: "recovery_exhausted", message: "Gave up." },
      state: "recovering",
    }));
    expect(port.snapshotOf(ROUTE)).toEqual({
      revision: "9",
      sessionId: STOPPED.id,
      starting: false,
    });
  });

  it("hears the Node's words when it refuses, and reads nothing again", async () => {
    const { port, refreshes } = portOn(
      () => STOPPED,
      refusing("The Node keeps this Session as it is."),
    );
    expect(
      await heard<ResumeOutcome>((onOutcome) => {
        port.resume(ROUTE, onOutcome);
      }),
    ).toEqual({
      status: "failed",
      text: "The Node did not say where the Session stands. Try again.",
    });
    expect(
      await heard<PausePreview>((onPreview) => {
        port.pause(ROUTE, onPreview);
      }),
    ).toMatchObject({ status: "failed" });
    expect(refreshes).toEqual([]);
  });
});
