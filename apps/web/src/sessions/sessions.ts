import type { SessionListResult } from "@maiaos/sdk";
import { Clock, Effect } from "effect";

import { readNode } from "../connection";
import type { SessionEntry } from "../session-state";

/** The largest page the Node serves for a list. */
const PAGE_SIZE = 100;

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
 * The first page of the Node's Sessions, from `session.list`: those of one
 * Project, or every Session the Node lists when the caller names none.
 */
export const listSessions = (projectId?: string) =>
  readNode((client, options) =>
    client.listSessions(
      { limit: PAGE_SIZE, ...(projectId === undefined ? {} : { projectId }) },
      options,
    ),
  ).pipe(Effect.map(entriesOf));

/** The Sessions of each Project, and the instant of the read: ages count from it. */
export type ProjectSessions = {
  readonly byProject: ReadonlyMap<string, readonly SessionEntry[]>;
  /** The clock at the read, in milliseconds. */
  readonly readAt: number;
};

/** The Sessions of each Project, by Project id: one read per Project, four at a time. */
export const listProjectSessions = (projectIds: readonly string[]) =>
  Effect.gen(function* () {
    const byProject = yield* Effect.forEach(
      projectIds,
      (projectId) =>
        Effect.map(
          listSessions(projectId),
          (entries) => [projectId, entries] as const,
        ),
      { concurrency: 4 },
    );
    const readAt = yield* Clock.currentTimeMillis;
    return { byProject: new Map(byProject), readAt } satisfies ProjectSessions;
  });
