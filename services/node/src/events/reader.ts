import type { DatabaseSync } from "node:sqlite";

import {
  EVENT_KIND_REGISTRY,
  type EventsReadParameters,
  type EventsReadResult,
} from "@maiaos/protocol";
import { Clock, Effect } from "effect";

import {
  asNodeRuntimeError,
  type NodeRuntimeError,
} from "../runtime/errors/index.js";

import {
  type EventsPage,
  type EventsReadContext,
  readEventsPage,
} from "./read.js";

export type JournalReader = {
  readonly read: (
    parameters: EventsReadParameters,
  ) => Effect.Effect<EventsReadResult, NodeRuntimeError>;
  /** A read that also says whether its cursor reached the head: a watcher keeps reading until then. */
  readonly readPage: (
    parameters: EventsReadParameters,
  ) => Effect.Effect<EventsPage, NodeRuntimeError>;
};

/** The kinds a request may read: those the registry marks public. */
const publicKinds = (): ReadonlySet<string> =>
  new Set(
    EVENT_KIND_REGISTRY.filter(({ exposure }) => exposure === "public").map(
      ({ kind }) => kind,
    ),
  );

const readJournalPage = (
  input: {
    readonly database: DatabaseSync;
    readonly key: Effect.Effect<Buffer, NodeRuntimeError>;
  },
  context: (key: Buffer, millis: number) => EventsReadContext,
  parameters: EventsReadParameters,
) =>
  Effect.gen(function* () {
    const key = yield* input.key;
    const millis = yield* Clock.currentTimeMillis;
    return yield* Effect.try({
      catch: (error) =>
        asNodeRuntimeError(
          error,
          "storage_failed",
          "The Maia event journal could not be read.",
        ),
      try: () =>
        readEventsPage(input.database, context(key, millis), parameters),
    });
  });

/** Reads the journal for requests; every call recomputes the visible kinds. */
export const makeJournalReader = (input: {
  readonly database: DatabaseSync;
  /** Resolved on the first read; a failure fails the read, never the Node. */
  readonly key: Effect.Effect<Buffer, NodeRuntimeError>;
  readonly visibleKinds?: () => ReadonlySet<string>;
}): JournalReader => {
  const visibleKinds = input.visibleKinds ?? publicKinds;
  const context = (key: Buffer, millis: number): EventsReadContext => ({
    key,
    now: new Date(millis).toISOString(),
    visibleKinds: visibleKinds(),
  });
  const readPage = (parameters: EventsReadParameters) =>
    readJournalPage(input, context, parameters);
  return {
    read: (parameters) =>
      readPage(parameters).pipe(Effect.map(({ result }) => result)),
    readPage,
  };
};
