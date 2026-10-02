import type { Session } from "@maiaos/protocol";
import * as Effect from "effect/Effect";

import type { LocalNodeClient } from "../client/index.js";

import {
  awaitSessionRunningWith,
  createSessionsWith,
  fromPromiseClient,
  planSessionCreationWith,
} from "./effect.js";
import type {
  SessionCreationClient,
  SessionCreationInput,
  SessionCreationOutcome,
  SessionCreationPlan,
} from "./tasks.js";

/** Fresh IDs for commands and request messages, from the caller's generator. */
export type NewIdentifier = (prefix: "command" | "request") => string;

type FacadeOptions = {
  readonly newId: NewIdentifier;
  readonly signal?: AbortSignal;
};

const run = <TValue>(
  program: Effect.Effect<TValue, unknown>,
  signal: AbortSignal | undefined,
): Promise<TValue> =>
  Effect.runPromise(program, signal === undefined ? undefined : { signal });

const nextId =
  (newId: NewIdentifier) =>
  (prefix: "command" | "request"): Effect.Effect<string> =>
    Effect.sync(() => newId(prefix));

/**
 * Splits the text into bounded tasks, chooses the Workspace and mints every
 * command ID once. The one request is `workspace.list`, when the input
 * names a Project.
 */
export const planSessionCreation = (
  client: SessionCreationClient,
  input: SessionCreationInput,
  options: FacadeOptions,
): Promise<SessionCreationPlan> =>
  run(
    planSessionCreationWith(
      fromPromiseClient(client),
      input,
      nextId(options.newId),
    ),
    options.signal,
  );

/**
 * Runs a plan: for each item, at most four at a time, `session.create`,
 * `session.start`, a wait until the runtime runs, then the task as the first
 * `turn.send`. Each item's failure becomes its outcome; the promise rejects
 * on cancellation alone. With `previous`, the items that have not settled
 * run again with the same command IDs and request bodies, so the Node
 * returns the original Sessions and turns instead of creating new ones.
 */
export const createSessions = (
  client: SessionCreationClient,
  plan: SessionCreationPlan,
  options: FacadeOptions & {
    readonly onProgress?: (outcomes: readonly SessionCreationOutcome[]) => void;
    readonly previous?: readonly SessionCreationOutcome[];
  },
): Promise<readonly SessionCreationOutcome[]> => {
  const { newId, onProgress, previous, signal } = options;
  return run(
    createSessionsWith(fromPromiseClient(client), plan, {
      nextId: nextId(newId),
      ...(previous === undefined ? {} : { previous }),
      ...(onProgress === undefined
        ? {}
        : {
            report: (outcomes: readonly SessionCreationOutcome[]) =>
              Effect.ignore(
                Effect.try(() => {
                  onProgress(outcomes);
                }),
              ),
          }),
    }),
    signal,
  );
};

/**
 * Polls `session.show` with backoff until the Session runs or stops, and
 * resolves to it; at the deadline it resolves to the last state seen. Read
 * `state === "running"` before sending a turn.
 */
export const awaitSessionRunning = (
  client: Pick<LocalNodeClient, "showSession">,
  sessionId: string,
  options: FacadeOptions & { readonly deadlineMilliseconds: number },
): Promise<Session> =>
  run(
    awaitSessionRunningWith(fromPromiseClient(client), sessionId, {
      deadlineMilliseconds: options.deadlineMilliseconds,
      nextId: nextId(options.newId),
    }),
    options.signal,
  );
