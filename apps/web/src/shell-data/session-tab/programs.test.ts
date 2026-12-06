import { Effect, Layer } from "effect";
import { describe, expect, it } from "vitest";

import { Connection, makeConnection } from "../../connection";
import {
  failedWith,
  fakePage,
  listed,
  type Sent,
  sessionRecord,
  succeeded,
} from "../../testing/fake-page";

import { readSessionTab } from "./programs";

const CODING = {
  executor: { connectionId: "connection_one", kind: "claude-code" },
  worktree: {
    baseRef: "main",
    baseRevision: "a".repeat(40),
    branch: "maia/one",
    setup: "none",
    state: "active",
  },
} as const;

const payloadOf = (sent: Sent) => {
  const payload: unknown = Reflect.get(JSON.parse(sent.body), "payload");
  return {
    method: String(Reflect.get(new Object(payload), "method")),
    parameters: Reflect.get(new Object(payload), "parameters"),
  };
};

const GIT = {
  ahead: 1,
  baseRef: "main",
  baseRevision: "a".repeat(40),
  behind: 0,
  branch: "maia/one",
  changedFiles: 0,
  dirty: false,
  headRevision: "b".repeat(40),
  method: "session.git.status",
  observedAt: "2026-12-06T11:00:00.000Z",
  sessionId: "session_one",
};

/** A Node that shows one Session and answers each tab read; `refuse` names the reads it refuses. */
const nodeOf =
  (fields: object, refuse: readonly string[] = []) =>
  (sent: Sent): Response => {
    const { method } = payloadOf(sent);
    if (refuse.includes(method))
      return failedWith(
        sent,
        { code: "configuration_invalid", message: "Refused." },
        500,
      );
    switch (method) {
      case "session.diff":
        return succeeded(sent, {
          baseRevision: "a".repeat(40),
          branch: "maia/one",
          deletions: 4,
          files: [],
          insertions: 16,
          method,
          sessionId: "session_one",
          totalFiles: 3,
        });
      case "session.git.status":
        return succeeded(sent, GIT);
      case "session.list":
        return listed(sent, method, [
          sessionRecord("child_one", { parentSessionId: "session_one" }),
        ]);
      case "session.placement.show":
        return succeeded(sent, {
          capacity: { activeSessions: 2, maximumActiveSessions: 8 },
          executor: { accounts: 1, id: "claude-code", registered: true },
          login: "signed-in",
          method,
          ready: true,
        });
      default:
        return succeeded(sent, {
          method,
          session: sessionRecord("session_one", fields),
        });
    }
  };

const readOnce = async (fields: object, refuse?: readonly string[]) => {
  const page = fakePage(nodeOf(fields, refuse));
  const reading = await Effect.runPromise(
    readSessionTab("session_one").pipe(
      Effect.provide(Layer.succeed(Connection, makeConnection(page.platform))),
    ),
  );
  return { reading, sent: page.sent.map(payloadOf) };
};

describe("readSessionTab", () => {
  it("reads a coding Session's Git status, line totals, placement and children", async () => {
    const { reading, sent } = await readOnce(CODING);
    expect(sent.map(({ method }) => method).toSorted()).toEqual([
      "session.diff",
      "session.git.status",
      "session.list",
      "session.placement.show",
      "session.show",
    ]);
    expect(sent.find(({ method }) => method === "session.diff")).toEqual({
      method: "session.diff",
      parameters: { sessionId: "session_one", stat: true },
    });
    expect(
      sent.find(({ method }) => method === "session.list")?.parameters,
    ).toMatchObject({ parentSessionId: "session_one" });
    expect(reading).toMatchObject({
      children: { items: [{ id: "child_one" }], more: false },
      diff: { deletions: 4, insertions: 16, totalFiles: 3 },
      git: { branch: "maia/one" },
      placement: { capacity: { activeSessions: 2 } },
    });
  });

  it("never asks for Git or a diff without a worktree, nor a placement without an executor", async () => {
    const { reading, sent } = await readOnce({});
    expect(sent.map(({ method }) => method).toSorted()).toEqual([
      "session.list",
      "session.show",
    ]);
    expect(reading.git).toBeUndefined();
    expect(reading.diff).toBeUndefined();
    expect(reading.placement).toBeUndefined();
  });

  it("leaves out a part the Node refused and keeps the rest", async () => {
    const { reading } = await readOnce(CODING, [
      "session.git.status",
      "session.placement.show",
    ]);
    expect(reading.git).toBeUndefined();
    expect(reading.placement).toBeUndefined();
    expect(reading.diff?.totalFiles).toBe(3);
  });

  it("fails when the Node refuses the Session itself", async () => {
    const page = fakePage(nodeOf({}, ["session.show"]));
    const exit = await Effect.runPromiseExit(
      readSessionTab("session_one").pipe(
        Effect.provide(
          Layer.succeed(Connection, makeConnection(page.platform)),
        ),
      ),
    );
    expect(exit._tag).toBe("Failure");
  });
});
