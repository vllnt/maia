import { Effect } from "effect";

import { sessionRequest, type Swarm } from "../../testing/swarm.js";

export const observe = (swarm: Swarm, sessionIds: readonly string[]) =>
  Effect.flatMap(
    sessionRequest(swarm, {
      method: "session.observe",
      parameters: { sessionIds: [...sessionIds] },
    }),
    (result) =>
      result.method === "session.observe"
        ? Effect.succeed(
            Object.fromEntries(
              result.items.map((item) => [item.sessionId, item.attention]),
            ),
          )
        : Effect.die("session.observe"),
  );

type ListFilter = {
  readonly attention?: boolean;
  readonly limit?: number;
  readonly states?: readonly ("failed" | "running")[];
};

/** The whole Node's Session list: each listed Session's attention, by ID. */
export const list = (swarm: Swarm, filter: ListFilter = {}) =>
  Effect.flatMap(
    sessionRequest(swarm, {
      method: "session.list",
      parameters: {
        afterCursor: "0",
        limit: filter.limit ?? 50,
        ...(filter.attention === undefined
          ? {}
          : { attention: filter.attention }),
        ...(filter.states === undefined ? {} : { states: [...filter.states] }),
      },
    }),
    (result) =>
      result.method === "session.list"
        ? Effect.succeed({
            attention: Object.fromEntries(
              (result.attention ?? []).map((item) => [
                item.sessionId,
                item.attention,
              ]),
            ),
            ids: result.items.map((session) => session.id),
            more: result.nextCursor !== undefined,
          })
        : Effect.die("session.list"),
  );
