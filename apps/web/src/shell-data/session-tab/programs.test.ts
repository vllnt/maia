import { MAIA_PROTOCOL_VERSION } from "@maiaos/sdk";
import { Effect, Layer } from "effect";
import { describe, expect, it } from "vitest";

import {
  Connection,
  makeConnection,
  makeShellConnection,
} from "../../connection";
import {
  failedWith,
  fakePage,
  ORIGIN,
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
    parameters: new Object(Reflect.get(new Object(payload), "parameters")),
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

/** The Session's harness runs one job the Session waits on. */
const BACKGROUND = {
  jobs: [
    {
      id: "job_watch",
      kind: "monitor",
      label: "Watch the build",
      marked: true,
      startedAt: "2026-12-06T10:00:00.000Z",
      state: "running",
      stoppable: true,
    },
  ],
  method: "session.background.list",
  observed: true,
  observedAt: "2026-12-06T11:00:00.000Z",
  sessionId: "session_one",
};

/** The Node's answer to a read it does not serve: refused, not offered, gone quiet or busy. */
const REFUSALS = {
  busy: [{ code: "saturated", message: "Busy." }, 429],
  denied: [{ code: "role_denied", message: "Not this role." }, 403],
  failed: [{ code: "configuration_invalid", message: "Broken." }, 500],
  offline: [{ code: "node_unavailable", message: "No reply." }, 503],
  repository: [
    { code: "repository_invalid", message: "Worktree is gone." },
    409,
  ],
  unavailable: [{ code: "unsupported_method", message: "Not here." }, 404],
} as const;

type Refusal = keyof typeof REFUSALS;

/** Which state filter a `session.list` read asked for: the running children or the earlier ones. */
const filterOf = (parameters: object) =>
  [Reflect.get(parameters, "states")].flat().includes("running")
    ? "running"
    : "earlier";

/**
 * A Node that shows one Session and answers each tab read. `refuse` names
 * the reads it refuses and how; `"session.list page 2"` refuses the second
 * page of the earlier children, after a first page that names a cursor.
 */
const nodeOf =
  (fields: object, refuse: Readonly<Record<string, Refusal>> = {}) =>
  (sent: Sent): Response => {
    const { method, parameters } = payloadOf(sent);
    const later = Reflect.get(parameters, "afterCursor") !== undefined;
    const refusal = refuse[later ? `${method} page 2` : method];
    if (refusal !== undefined) {
      const [error, status] = REFUSALS[refusal];
      return failedWith(sent, error, status);
    }
    switch (method) {
      case "session.background.list":
        return succeeded(sent, BACKGROUND);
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
      case "session.list": {
        const running = filterOf(parameters) === "running";
        const id = running ? "child_live" : `child_old_${String(later)}`;
        const paged = !running && !later && "session.list page 2" in refuse;
        return succeeded(sent, {
          items: [
            sessionRecord(id, {
              parentSessionId: "session_one",
              state: running ? "running" : "stopped",
            }),
          ],
          method,
          ...(paged ? { nextCursor: "1" } : {}),
        });
      }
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

const runRead = (
  fields: object,
  refuse?: Readonly<Record<string, Refusal>>,
) => {
  const page = fakePage(nodeOf(fields, refuse));
  const read = readSessionTab("session_one").pipe(
    Effect.provide(Layer.succeed(Connection, makeConnection(page.platform))),
  );
  return { page, read };
};

const readOnce = async (
  fields: object,
  refuse?: Readonly<Record<string, Refusal>>,
) => {
  const { page, read } = runRead(fields, refuse);
  const reading = await Effect.runPromise(read);
  return { reading, sent: page.sent.map(payloadOf) };
};

/** The fault a read fails with. */
const faultOf = (fields: object, refuse: Readonly<Record<string, Refusal>>) =>
  Effect.runPromise(Effect.flip(runRead(fields, refuse).read));

describe("readSessionTab", () => {
  it("reads a coding Session's Git status, line totals, placement, and running and earlier children", async () => {
    const { reading, sent } = await readOnce(CODING);
    expect(sent.map(({ method }) => method).toSorted()).toEqual([
      "session.background.list",
      "session.diff",
      "session.git.status",
      "session.list",
      "session.list",
      "session.placement.show",
      "session.show",
    ]);
    expect(sent.find(({ method }) => method === "session.diff")).toEqual({
      method: "session.diff",
      parameters: { sessionId: "session_one", stat: true },
    });
    expect(sent.find(({ method }) => method === "session.show")).toEqual({
      method: "session.show",
      parameters: {
        includeContextBreakdown: true,
        includeWorktreePath: true,
        sessionId: "session_one",
      },
    });
    // The running children come on a page of their own, so the earlier ones never push them past the paging cap.
    expect(
      sent
        .filter(({ method }) => method === "session.list")
        .map(({ parameters }) => parameters),
    ).toEqual(
      expect.arrayContaining([
        {
          limit: 100,
          parentSessionId: "session_one",
          states: [
            "recovering",
            "running",
            "starting",
            "stopping",
            "waiting-approval",
          ],
        },
        {
          limit: 100,
          parentSessionId: "session_one",
          states: ["failed", "idle", "interrupted", "stopped"],
        },
      ]),
    );
    expect(
      sent.find(({ method }) => method.startsWith("session.background")),
    ).toEqual({
      method: "session.background.list",
      parameters: { sessionId: "session_one" },
    });
    expect(reading).toMatchObject({
      background: { jobs: [{ id: "job_watch", marked: true }], observed: true },
      children: {
        earlier: [{ id: "child_old_false" }],
        more: false,
        running: [{ id: "child_live" }],
      },
      diff: { deletions: 4, insertions: 16, totalFiles: 3 },
      git: { branch: "maia/one" },
      placement: { capacity: { activeSessions: 2 } },
    });
  });

  it("never asks for Git or a diff without a worktree, nor a placement without an executor", async () => {
    const { reading, sent } = await readOnce({});
    expect(sent.map(({ method }) => method).toSorted()).toEqual([
      "session.background.list",
      "session.list",
      "session.list",
      "session.show",
    ]);
    expect(reading.git).toBeUndefined();
    expect(reading.diff).toBeUndefined();
    expect(reading.placement).toBeUndefined();
  });

  it("leaves out a part the Node refused or does not offer, and keeps the rest", async () => {
    const { reading } = await readOnce(CODING, {
      "session.background.list": "unavailable",
      "session.git.status": "denied",
      "session.placement.show": "unavailable",
    });
    expect(reading.background).toBeUndefined();
    expect(reading.git).toBeUndefined();
    expect(reading.placement).toBeUndefined();
    expect(reading.diff?.totalFiles).toBe(3);
    expect(reading.children?.running).toHaveLength(1);
  });

  it("drops worktree details when the Node can no longer verify the repository", async () => {
    const { reading } = await readOnce(CODING, {
      "session.diff": "repository",
      "session.git.status": "repository",
    });
    expect(reading.worktreePath).toBeUndefined();
    expect(reading.git).toBeUndefined();
    expect(reading.diff).toBeUndefined();
    expect(reading.children?.running).toHaveLength(1);
    expect(reading.placement?.capacity.activeSessions).toBe(2);
  });

  it.each(["session.diff", "session.git.status"])(
    "drops a verified path if %s finds the repository has since disappeared",
    async (method) => {
      const path = "/worktrees/session-one";
      const fields = { ...CODING, worktree: { ...CODING.worktree, path } };
      const current = await readOnce(fields);
      expect(current.reading.worktreePath).toBe(path);

      const { reading } = await readOnce(fields, { [method]: "repository" });
      expect(reading.worktreePath).toBeUndefined();
      expect(reading.git).toBeUndefined();
      expect(reading.diff).toBeUndefined();
      expect(reading.children?.running).toHaveLength(1);
    },
  );

  it("skips both Git reads for a removed worktree", async () => {
    const { reading, sent } = await readOnce({
      ...CODING,
      worktree: { ...CODING.worktree, state: "removed" },
    });
    expect(sent.map(({ method }) => method)).not.toContain(
      "session.git.status",
    );
    expect(sent.map(({ method }) => method)).not.toContain("session.diff");
    expect(reading.worktreePath).toBeUndefined();
  });

  it("clears removed worktree details even while lineage is busy", async () => {
    const { reading } = await readOnce(
      { ...CODING, worktree: { ...CODING.worktree, state: "removed" } },
      { "session.list": "busy" },
    );
    expect(reading).toMatchObject({
      diff: undefined,
      git: undefined,
      placement: { capacity: { activeSessions: 2 } },
    });
    expect(reading.worktreePath).toBeUndefined();
  });

  it("clears invalid worktree details even when the other Git read fails", async () => {
    const { reading } = await readOnce(
      { ...CODING, worktree: { ...CODING.worktree, path: "/worktrees/one" } },
      { "session.diff": "offline", "session.git.status": "repository" },
    );
    expect(reading.diff).toBeUndefined();
    expect(reading.git).toBeUndefined();
    expect(reading.worktreePath).toBeUndefined();
    expect(reading.children?.running).toHaveLength(1);
  });

  it("fails the read when a part finds the Node busy or silent, so the tab keeps its last reading", async () => {
    await expect(
      faultOf(CODING, { "session.git.status": "offline" }),
    ).resolves.toBe("offline");
    await expect(faultOf(CODING, { "session.diff": "busy" })).resolves.toBe(
      "busy",
    );
    await expect(faultOf(CODING, { "session.diff": "failed" })).resolves.toBe(
      "failed",
    );
  });

  it("fails on a silent second page of earlier children, and leaves them out on a refused one", async () => {
    await expect(
      faultOf(CODING, { "session.list page 2": "offline" }),
    ).resolves.toBe("offline");
    const { reading } = await readOnce(CODING, {
      "session.list page 2": "denied",
    });
    // A refused page leaves the whole children part out, never half a list.
    expect(reading.children).toBeUndefined();
    expect(reading.git?.branch).toBe("maia/one");
  });

  it.each(["browser", "desktop", "iOS"] as const)(
    "keeps the Session tab usable when an older Node refuses the path opt-in over the %s transport",
    async (transport) => {
      const answer = nodeOf(CODING);
      const page = fakePage((sent) => {
        const { parameters } = payloadOf(sent);
        if (Reflect.get(parameters, "includeWorktreePath") !== true)
          return answer(sent);
        return Response.json(
          {
            kind: "response",
            messageId: "response_refused",
            payload: {
              error: {
                code: "frame_invalid",
                message: "Invalid frame.",
                retryable: false,
              },
              ok: false,
            },
            protocolVersion: MAIA_PROTOCOL_VERSION,
          },
          { status: 400 },
        );
      });
      const connection =
        transport === "browser"
          ? makeConnection(page.platform)
          : makeShellConnection({
              command: () => Promise.reject(new Error("Unexpected command.")),
              openChannel: () => {
                throw new Error("Unexpected channel.");
              },
              projection: "desktop",
              request: (command, { envelope }) => {
                if (command !== "node_request")
                  return Promise.reject(new Error("Unexpected cancel."));
                return Effect.runPromise(
                  Effect.promise(() =>
                    page.fetch(`${ORIGIN}/api/v1/operations`, {
                      body: JSON.stringify(envelope),
                      method: "POST",
                    }),
                  ).pipe(
                    Effect.flatMap((response) =>
                      transport === "desktop" && response.status === 400
                        ? Effect.fail({ reason: "request_denied" })
                        : Effect.promise(() => response.json()),
                    ),
                  ),
                );
              },
            });
      const reading = await Effect.runPromise(
        readSessionTab("session_one").pipe(
          Effect.provide(Layer.succeed(Connection, connection)),
        ),
      );
      expect(reading.git?.branch).toBe("maia/one");
      expect(reading.worktreePath).toBeUndefined();
      expect(
        page.sent
          .map(payloadOf)
          .filter(({ method }) => method === "session.show"),
      ).toEqual([
        {
          method: "session.show",
          parameters: {
            includeContextBreakdown: true,
            includeWorktreePath: true,
            sessionId: "session_one",
          },
        },
        { method: "session.show", parameters: { sessionId: "session_one" } },
      ]);
    },
  );

  it("fails with the Node's fault when it refuses the Session itself", async () => {
    await expect(faultOf({}, { "session.show": "denied" })).resolves.toBe(
      "denied",
    );
  });
});
