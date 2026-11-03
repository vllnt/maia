import { DEFAULT_SESSION_LIST_PAGE_SIZE } from "@maiaos/protocol";
import { describe, expect, it } from "vitest";

import {
  makeSessionTestDatabase,
  sessionTestRecordedAt,
} from "../../../testing/database.js";
import { createSession } from "../index.js";

import { listSessions } from "./queries.js";
import { sessionCreateRequestDigest } from "./request-digest.js";

describe("Session list query", () => {
  it("reads a list without cursor or limit as the default-size first page", () => {
    const database = makeSessionTestDatabase();
    const created = Array.from(
      { length: DEFAULT_SESSION_LIST_PAGE_SIZE + 1 },
      (_, index) => {
        const parameters = {
          commandId: `command_list_${String(index)}`,
          expectedRevision: "0",
          workspaceId: "workspace_01",
        } as const;
        return createSession(
          database,
          {
            actorId: "actor_local_user",
            parameters,
            requestDigest: sessionCreateRequestDigest(parameters),
          },
          sessionTestRecordedAt,
        ).session.id;
      },
    );
    const first = listSessions(database, {});
    expect(first.items.map(({ id }) => id)).toEqual(
      created.slice(0, DEFAULT_SESSION_LIST_PAGE_SIZE),
    );
    expect(first.nextCursor).toBeDefined();
    expect(
      listSessions(database, { afterCursor: first.nextCursor }).items.map(
        ({ id }) => id,
      ),
    ).toEqual(created.slice(DEFAULT_SESSION_LIST_PAGE_SIZE));
    database.close();
  });

  it("filters by every label before the page is cut", () => {
    const database = makeSessionTestDatabase();
    const make = (index: number, labels?: Record<string, string>) => {
      const parameters = {
        commandId: `command_label_${String(index)}`,
        expectedRevision: "0",
        ...(labels === undefined ? {} : { labels }),
        workspaceId: "workspace_01",
      } as const;
      return createSession(
        database,
        {
          actorId: "actor_local_user",
          parameters,
          requestDigest: sessionCreateRequestDigest(parameters),
        },
        sessionTestRecordedAt,
      ).session.id;
    };
    const ids = [
      make(0, { lane: "a", owner: "ana" }),
      make(1),
      make(2, { owner: "ana" }),
      make(3, { lane: "a", owner: "bo" }),
      make(4, { lane: "a", owner: "ana" }),
    ];
    const listed = (labels: Record<string, string>, limit?: number) =>
      listSessions(database, {
        labels,
        ...(limit === undefined ? {} : { limit }),
      });
    expect(listed({ owner: "ana" }).items.map(({ id }) => id)).toEqual([
      ids[0],
      ids[2],
      ids[4],
    ]);
    expect(
      listed({ lane: "a", owner: "ana" }).items.map(({ id }) => id),
    ).toEqual([ids[0], ids[4]]);
    expect(listed({ owner: "nobody" }).items).toEqual([]);
    const page = listed({ owner: "ana" }, 2);
    expect(page.items.map(({ id }) => id)).toEqual([ids[0], ids[2]]);
    expect(
      listSessions(database, {
        afterCursor: page.nextCursor,
        labels: { owner: "ana" },
      }).items.map(({ id }) => id),
    ).toEqual([ids[4]]);
    database.close();
  });
});
