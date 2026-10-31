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

import { type EventsReadContext, readEvents } from "./read.js";

export type JournalReader = {
  readonly read: (
    parameters: EventsReadParameters,
  ) => Effect.Effect<EventsReadResult, NodeRuntimeError>;
};

/** The kinds a request may read: those the registry marks public. */
const publicKinds = (): ReadonlySet<string> =>
  new Set(
    EVENT_KIND_REGISTRY.filter(({ exposure }) => exposure === "public").map(
      ({ kind }) => kind,
    ),
  );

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
  return {
    read: (parameters) =>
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
            readEvents(input.database, context(key, millis), parameters),
        });
      }),
  };
};
