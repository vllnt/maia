import type { SessionListResult } from "@maiaos/sdk";
import { Clock, Effect } from "effect";

import { readEveryPage, readNode } from "../connection";
import type { SessionEntry } from "../session-state";

/** The largest page the Node serves for a list: a shorter page holds the whole list. */
export const SESSION_PAGE_SIZE = 100;

/** The Sessions of a page, each with the attention flag the Node listed it with. */
export const entriesOf = ({
  attention,
  items,
}: Pick<SessionListResult, "attention" | "items">): readonly SessionEntry[] => {
  const flagged = new Map(
    (attention ?? []).map((flag) => [flag.sessionId, flag.attention]),
  );
  return items.map((session) => {
    const flag = flagged.get(session.id);
    return flag === undefined ? { session } : { attention: flag, session };
  });
};

/**
 * The Node's Sessions, from `session.list` page by page: those of one
 * Project, or every Session the Node lists when the caller names none, and
 * whether the Node holds more past the pages read (`MAX_LIST_PAGES`).
 */
export const listSessions = (projectId?: string) =>
  readEveryPage((afterCursor) =>
    readNode((client, options) =>
      client.listSessions(
        {
          ...(afterCursor === undefined ? {} : { afterCursor }),
          limit: SESSION_PAGE_SIZE,
          ...(projectId === undefined ? {} : { projectId }),
        },
        options,
      ),
    ).pipe(
      Effect.map((page) => ({
        items: entriesOf(page),
        ...(page.nextCursor === undefined
          ? {}
          : { nextCursor: page.nextCursor }),
      })),
    ),
  );

/** The Sessions of each Project, and the instant of the read: ages count from it. */
export type ProjectSessions = {
  readonly byProject: ReadonlyMap<string, readonly SessionEntry[]>;
  /** The Projects whose list holds more Sessions than the page read (`MAX_LIST_PAGES`). */
  readonly more: ReadonlySet<string>;
  /** The clock at the read, in milliseconds. */
  readonly readAt: number;
};

/** The Sessions of each Project, by Project id: every page of each Project's list, four Projects at a time. */
export const listProjectSessions = (projectIds: readonly string[]) =>
  Effect.gen(function* () {
    const lists = yield* Effect.forEach(
      projectIds,
      (projectId) =>
        Effect.map(
          listSessions(projectId),
          (list) => [projectId, list] as const,
        ),
      { concurrency: 4 },
    );
    const readAt = yield* Clock.currentTimeMillis;
    return {
      byProject: new Map(lists.map(([id, { items }]) => [id, items])),
      more: new Set(lists.filter(([, { more }]) => more).map(([id]) => id)),
      readAt,
    } satisfies ProjectSessions;
  });
