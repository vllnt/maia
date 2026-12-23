import {
  connectionGithubShowResultSchema,
  prStatusResultSchema,
} from "@maiaos/protocol";
import { Schema } from "effect";

import { countPrWakes } from "../wake/index.js";

import type { GithubStoreContext } from "./contract.js";
import {
  CONNECTION_COLUMNS,
  LINK_COLUMNS,
  observationFromJson,
  requireConnection,
  requireSession,
  toConnection,
  toStoredLink,
} from "./records.js";

const MAX_LISTED_CONNECTIONS = 100;

/** The Connections, oldest first, or the one named; it carries no key material. */
export const showConnections = (
  context: GithubStoreContext,
  connectionId: string | undefined,
) =>
  connectionGithubShowResultSchema.parse({
    connections:
      connectionId === undefined
        ? context.database
            .prepare(
              `SELECT ${CONNECTION_COLUMNS} FROM github_connections
               ORDER BY created_at, connection_id LIMIT ?`,
            )
            .all(MAX_LISTED_CONNECTIONS)
            .map(toConnection)
        : [requireConnection(context.database, connectionId)],
    method: "connection.github.show",
  });

const wakeCountsSchema = Schema.Struct({
  n: Schema.Number,
  wake: Schema.String,
});
const decodeWakeCount = Schema.decodeUnknownSync(wakeCountsSchema);

/**
 * A link's wakes by outcome: delivered once a turn carries the event;
 * skipped when its author is off the allow-list or the Node refused the
 * turn. An event still waiting for its turn counts in neither.
 */
const wakeCounts = (context: GithubStoreContext, linkId: string) => {
  const counts = context.database
    .prepare(
      "SELECT wake, count(*) AS n FROM pr_events WHERE link_id = ? GROUP BY wake",
    )
    .all(linkId)
    .map((row) => decodeWakeCount(row));
  const countOf = (wake: string) =>
    counts.find((entry) => entry.wake === wake)?.n ?? 0;
  const fires = countPrWakes(context.database, linkId);
  return {
    delivered: countOf("delivered") + fires.delivered,
    skipped: countOf("skipped") + fires.refused,
  };
};

/**
 * A Session's linked pull requests with what the last poll read, leaving out
 * an unlinked one. This reads the store, never GitHub.
 */
export const showStatus = (context: GithubStoreContext, sessionId: string) => {
  requireSession(context.database, sessionId);
  const statuses = context.database
    .prepare(
      `SELECT ${LINK_COLUMNS} FROM pr_links
       WHERE session_id = ? AND unlinked_at IS NULL
       ORDER BY created_at, link_id`,
    )
    .all(sessionId)
    .map((row) => {
      const stored = toStoredLink(row);
      return {
        link: stored.link,
        ...(stored.observationJson === null
          ? {}
          : { observation: observationFromJson(stored.observationJson) }),
        ...(stored.pollError === null ? {} : { pollError: stored.pollError }),
        wakes: wakeCounts(context, stored.link.linkId),
      };
    });
  return prStatusResultSchema.parse({
    method: "pr.status",
    sessionId,
    statuses,
  });
};
