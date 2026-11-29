import { it } from "@effect/vitest";
import { Effect } from "effect";
import { describe, expect } from "vitest";

import { readUpdateBlockers, type UpdateBlockerReads } from "./blockers.js";

type Stored = {
  readonly id: string;
  readonly queued?: number;
  readonly state: string;
};

/** A Node's two reads over `sessions`, paged by position; `asked` records each page's cursor and each queue read. */
const readsOver = (sessions: readonly Stored[]) => {
  const asked: string[] = [];
  const reads: UpdateBlockerReads<string> = {
    listSessions: ({ afterCursor, limit }) => {
      asked.push(`list ${afterCursor ?? "start"}`);
      const from = Number(afterCursor ?? "0");
      const end = from + limit;
      return Effect.succeed({
        items: sessions.slice(from, end),
        ...(end < sessions.length ? { nextCursor: String(end) } : {}),
      });
    },
    readTurnQueue: (sessionId) => {
      asked.push(`queue ${sessionId}`);
      const queued = sessions.find(({ id }) => id === sessionId)?.queued ?? 0;
      return Effect.succeed({ queue: Array.from({ length: queued }) });
    },
  };
  return { asked, reads };
};

describe("the Sessions that block an update", () => {
  it.effect(
    "gives each state its reason, counts a running Session by its turns alone and keeps the listed order",
    () =>
      Effect.gen(function* () {
        const { asked, reads } = readsOver([
          { id: "a", state: "starting" },
          { id: "b", state: "running" },
          { id: "c", queued: 1, state: "running" },
          { id: "d", state: "waiting-approval" },
          { id: "e", state: "stopping" },
          { id: "f", state: "recovering" },
        ]);
        expect(yield* readUpdateBlockers(reads)).toEqual({
          blocking: [
            { sessionId: "a", why: "starting" },
            { sessionId: "c", why: "turn" },
            { sessionId: "d", why: "waiting-approval" },
            { sessionId: "e", why: "stopping" },
            { sessionId: "f", why: "recovering" },
          ],
          blockingTotal: 5,
        });
        expect(asked).toEqual(["list start", "queue b", "queue c"]);
      }),
  );

  it.effect("reports no blocker for a Node with no Session", () =>
    Effect.gen(function* () {
      expect(yield* readUpdateBlockers(readsOver([]).reads)).toEqual({
        blocking: [],
        blockingTotal: 0,
      });
    }),
  );

  it.effect(
    "reads every page, lists the first 32 blockers and counts them all",
    () =>
      Effect.gen(function* () {
        const { asked, reads } = readsOver(
          Array.from({ length: 240 }, (_, index) => ({
            id: `s${String(index)}`,
            state: index % 2 === 0 ? "starting" : "running",
          })),
        );
        const found = yield* readUpdateBlockers(reads);
        expect(found.blockingTotal).toBe(120);
        expect(found.blocking).toHaveLength(32);
        expect(found.blocking.at(-1)).toEqual({
          sessionId: "s62",
          why: "starting",
        });
        expect(asked.filter((call) => call.startsWith("list "))).toEqual([
          "list start",
          "list 100",
          "list 200",
        ]);
      }),
  );

  it.effect("fails with the failure of a read", () =>
    Effect.gen(function* () {
      const { reads } = readsOver([{ id: "a", state: "running" }]);
      const failed = yield* Effect.flip(
        readUpdateBlockers({
          ...reads,
          readTurnQueue: () => Effect.fail("unreadable"),
        }),
      );
      expect(failed).toBe("unreadable");
    }),
  );
});
