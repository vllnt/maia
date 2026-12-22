import { Effect } from "effect";
import { KeyValueStore } from "effect/persistence";
import { describe, expect, it } from "vitest";

import type { SessionRow } from "../..";

import {
  changeOf,
  changesSince,
  decodeStoredSeen,
  encodeSeen,
  marksOf,
  watchedOf,
  withoutSessions,
} from "./changes";
import { markSeen, readSeen, writeSeen } from "./last-seen";

const row = (
  id: string,
  status: SessionRow["status"],
  updatedAt: string,
): SessionRow => ({
  age: "1m",
  executor: "alpha",
  id,
  result: "",
  status,
  statusLine: "",
  title: `Session ${id}`,
  updatedAt,
  when: "1m ago",
});

const T1 = "2026-11-26T10:00:00.000Z";
const T2 = "2026-11-26T11:00:00.000Z";

describe("one Session's change since a look", () => {
  it("counts a move into NEEDS YOU, a failure and an end once, on the status change", () => {
    const running = { status: "running", updatedAt: T1 };
    expect(changeOf(running, row("a", "needs-you", T2))).toBe("waiting");
    expect(changeOf(running, row("a", "failed", T2))).toBe("failed");
    expect(changeOf(running, row("a", "done", T2))).toBe("finished");
    expect(
      changeOf(
        { status: "needs-you", updatedAt: T1 },
        row("a", "needs-you", T2),
      ),
    ).toBeUndefined();
  });

  it("counts a reply when a Session ready for the next message changed since", () => {
    expect(
      changeOf({ status: "idle", updatedAt: T1 }, row("a", "idle", T2)),
    ).toBe("replied");
    expect(
      changeOf({ status: "idle", updatedAt: T1 }, row("a", "idle", T1)),
    ).toBeUndefined();
  });

  it("shows nothing for a running Session, and counts a new one by where it stands", () => {
    expect(
      changeOf({ status: "idle", updatedAt: T1 }, row("a", "running", T2)),
    ).toBeUndefined();
    expect(changeOf(undefined, row("a", "running", T2))).toBeUndefined();
    expect(changeOf(undefined, row("a", "needs-you", T2))).toBe("waiting");
  });
});

describe("every change since a look", () => {
  const data = {
    looseSessions: [row("loose", "done", T2)],
    projects: [
      {
        avatar: { initial: "P", tone: 1 as const },
        id: "p1",
        name: "Pantry",
        sessions: [
          row("reply", "idle", T2),
          row("ask", "needs-you", T1),
          row("same", "running", T1),
        ],
        unread: 0,
      },
    ],
  };
  const watched = watchedOf(data, "w1");
  const seen = {
    ask: { status: "running", updatedAt: T1 },
    loose: { status: "running", updatedAt: T1 },
    reply: { status: "idle", updatedAt: T1 },
    same: { status: "running", updatedAt: T1 },
  };

  it("lists what waits first, then ends and replies, with where each sits", () => {
    const changes = changesSince(seen, watched);
    expect(
      changes.map(({ kind, watched: { session } }) => [kind, session.id]),
    ).toEqual([
      ["waiting", "ask"],
      ["finished", "loose"],
      ["replied", "reply"],
    ]);
    expect(changes[0]?.watched).toMatchObject({
      projectId: "p1",
      workspaceId: "w1",
    });
    expect(changes[1]?.watched.projectId).toBeUndefined();
  });

  it("lists nothing for a Session the person snoozed", () => {
    const snoozed = watched.map((each) => ({
      ...each,
      session: { ...each.session, snoozedUntil: T2 },
    }));
    expect(changesSince(seen, snoozed)).toEqual([]);
  });

  it("lists nothing right after a look", () => {
    expect(changesSince(marksOf(watched), watched)).toEqual([]);
  });

  it("round-trips a look through its stored text and refuses a broken one", () => {
    const marks = marksOf(watched);
    expect(decodeStoredSeen(encodeSeen(marks))).toEqual(marks);
    expect(decodeStoredSeen("{not json")).toBeUndefined();
    expect(decodeStoredSeen()).toBeUndefined();
  });

  it("keeps a look per Workspace in the browser store, and merges marks into it", () => {
    const stored = Effect.runSync(
      Effect.gen(function* () {
        const before = yield* readSeen("w1");
        yield* writeSeen("w1", { a: { status: "idle" } });
        yield* markSeen("w1", { b: { status: "done", updatedAt: T2 } });
        return {
          after: yield* readSeen("w1"),
          before,
          other: yield* readSeen("w2"),
        };
      }).pipe(Effect.provide(KeyValueStore.layerMemory)),
    );
    expect(stored.before).toBeUndefined();
    expect(stored.other).toBeUndefined();
    expect(stored.after).toEqual({
      a: { status: "idle" },
      b: { status: "done", updatedAt: T2 },
    });
  });
});

/** One finished Session in no Project, archived or not. */
const looseData = (archived: boolean) => ({
  inboxUnread: 0,
  looseSessions: [
    {
      ...row("a", "done", T1),
      ...(archived ? { archived: true as const } : {}),
    },
  ],
  projects: [],
  workspaceId: "workspace_1",
  workspaces: [],
});

const idsOf = ({ looseSessions }: ReturnType<typeof looseData>) =>
  looseSessions.map(({ id }) => id);

describe("the data without what an action hides", () => {
  it("hides a held Session, and shows it in ARCHIVED once the Node lists it archived", () => {
    const hidden = new Set(["a"]);
    expect(idsOf(withoutSessions(looseData(false), hidden))).toEqual([]);
    expect(idsOf(withoutSessions(looseData(true), hidden))).toEqual(["a"]);
  });
});
