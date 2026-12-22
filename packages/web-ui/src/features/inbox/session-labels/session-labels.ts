import { useMemo } from "react";

import type { Approval, LocalNodeClient, Session } from "@maiaos/sdk";
import { Effect } from "effect";

import { readOnce, useHost } from "../../../host/index.js";
import { useLoaded } from "../../../records/index.js";

/** What a person calls the Session that asked: the title it has, and the Agent it follows. */
export type SessionLabel = {
  readonly agent?: string;
  readonly title?: string;
};

/** The labels of the Sessions the Node answered for, by Session identifier. */
export type SessionLabels = ReadonlyMap<string, SessionLabel>;

/** The labels before the first answer, and after reads that failed. */
export const NO_LABELS: SessionLabels = new Map();

const READS_AT_ONCE = 4;

const labelOf = ({ agentDefinitionRef, title }: Session): SessionLabel => ({
  ...(agentDefinitionRef === undefined
    ? {}
    : { agent: agentDefinitionRef.key }),
  ...(title === undefined ? {} : { title }),
});

/**
 * The labels of these Sessions: one `session.show` each, four at a time. A
 * Session whose read fails adds no label, so its request shows the identifier.
 */
export const labelsOf = (
  client: LocalNodeClient,
  sessionIds: readonly string[],
): Effect.Effect<SessionLabels> =>
  Effect.forEach(
    sessionIds,
    (sessionId) =>
      readOnce((options) => client.showSession({ sessionId }, options)).pipe(
        Effect.map(
          ({ session }): readonly (readonly [string, SessionLabel])[] => [
            [session.id, labelOf(session)],
          ],
        ),
        Effect.catch(() => Effect.succeed([])),
      ),
    { concurrency: READS_AT_ONCE },
  ).pipe(Effect.map((pairs) => new Map(pairs.flat())));

const wordsOf = (key: string): readonly string[] =>
  key === "" ? [] : key.split(" ");

/** The Sessions that asked these requests, each once and in order. */
export const askersOf = (
  approvals: readonly Pick<Approval, "sessionId">[],
): readonly string[] =>
  [...new Set(approvals.map(({ sessionId }) => sessionId))].toSorted();

/**
 * The labels of the Sessions that asked these requests. The Node answers one
 * read per Session, and answers again when another Session asks, so a Session
 * renamed meanwhile shows its new title when the screen opens again. Until
 * the first answer, and after a failed read, a request shows the identifier.
 */
export const useSessionLabels = (askers: readonly string[]): SessionLabels => {
  const { client } = useHost();
  const key = askers.join(" ");
  const read = useMemo(() => labelsOf(client, wordsOf(key)), [client, key]);
  const labels = useLoaded(read);
  return labels.status === "ready" ? labels.value : NO_LABELS;
};

/** What a request shows of the Session that asked: its title, else its identifier. */
export const nameOf = (labels: SessionLabels, sessionId: string): string =>
  labels.get(sessionId)?.title ?? sessionId;
