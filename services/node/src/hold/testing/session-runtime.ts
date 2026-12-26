import { performance } from "node:perf_hooks";

import type {
  HoldPlacePreviewResult,
  NodeApiObservationRecord,
} from "@maiaos/protocol";
import { Effect } from "effect";

import {
  type ExecutorRegistry,
  type ExecutorSessionActivationInput,
  makeConversationRuntimeService,
  type SessionConversation,
} from "../../harness/conversation/index.js";
import { RepositoryInspector } from "../../project-workspace/repository/index.js";
import type { NodeRuntimeError } from "../../runtime/errors/index.js";
import type { ResolvedProfilePaths } from "../../runtime/index.js";
import { endStoppedSessionRuntime } from "../../session/application/index.js";
import type { NodeDatabaseResource } from "../../storage/database/index.js";
import { testExecutorRegistry } from "../../testing/fake-runtimes/index.js";
import type { HoldRequestServices } from "../request/index.js";

import { createSession, sendTurn, startPiSession } from "./fixture.js";

export const healthyInspector = RepositoryInspector.of({
  inspect: () => Effect.die("Holds never inspect a repository."),
  revalidate: () => Effect.void,
});

/** One stable thread per Session, so a resume recovers the same thread. */
const conversation = (sessionId: string): SessionConversation => ({
  binding: {
    runtimeSessionId: `runtime_session_${sessionId}`,
    runtimeThreadId: `runtime_thread_${sessionId}`,
  },
  failure: Effect.never,
  prompt: (input) =>
    Effect.succeed({ requestId: input.requestId, settled: Effect.never }),
});

/** A fake executor whose turns never settle; closing its scope ends the "process". */
export const makeFakeExecutors = Effect.gen(function* () {
  const closedAt = new Map<string, number>();
  const runtime =
    yield* makeConversationRuntimeService<ExecutorSessionActivationInput>(
      {
        executableVersion: "0.0.0-test",
        openConversation: ({ activation }) =>
          Effect.acquireRelease(
            Effect.sync(() => conversation(activation.sessionId)),
            () =>
              Effect.sync(() => {
                closedAt.set(activation.sessionId, performance.now());
              }),
          ),
        runtimeName: "hold_test_executor",
      },
      { requestIdFor: (turnId) => `hold.${turnId}` },
    );
  const executors = testExecutorRegistry({ ["codex-cli"]: runtime });
  return { closedAt, executors };
});

const pollOnce = <TValue>(
  read: Effect.Effect<TValue, unknown>,
  done: (value: TValue) => boolean,
): Effect.Effect<TValue, unknown> =>
  read.pipe(
    Effect.flatMap((value) =>
      done(value)
        ? Effect.succeed(value)
        : Effect.sleep("2 millis").pipe(
            Effect.andThen(Effect.suspend(() => pollOnce(read, done))),
          ),
    ),
  );

/** Polls until `done`, failing the test after 10 seconds instead of hanging. */
export const pollUntil = <TValue>(
  read: Effect.Effect<TValue, unknown>,
  done: (value: TValue) => boolean,
): Effect.Effect<TValue, unknown> =>
  pollOnce(read, done).pipe(Effect.timeout("10 seconds"));

/** Every journal event, page by page. */
export const allEvents = (
  database: NodeDatabaseResource,
  afterCursor = "0",
): Effect.Effect<readonly NodeApiObservationRecord[], NodeRuntimeError> =>
  database.listObservationRecords({ afterCursor, limit: 64 }).pipe(
    Effect.flatMap((page) => {
      const last = page.at(-1);
      return last === undefined
        ? Effect.succeed(page)
        : allEvents(database, last.eventCursor).pipe(
            Effect.map((rest) => [...page, ...rest]),
          );
    }),
  );

export const confirmRequest = (preview: HoldPlacePreviewResult) =>
  ({
    method: "hold.place.confirm",
    parameters: {
      commandId: preview.commandId,
      inputDigest: preview.inputDigest,
      proof: preview.proof,
      reason: preview.reason,
      running: preview.running,
      targets: preview.targets,
    },
  }) as const;

export type Base = {
  readonly database: NodeDatabaseResource;
  readonly holds: HoldRequestServices;
  readonly paths: ResolvedProfilePaths;
};
export type Harness = Base & {
  readonly closedAt: ReadonlyMap<string, number>;
  readonly executors: ExecutorRegistry;
};

export const holdServices = (
  database: NodeDatabaseResource,
  executors?: ExecutorRegistry,
): HoldRequestServices => ({
  database,
  endSessionRuntime: (sessionId) =>
    endStoppedSessionRuntime(
      { database, ...(executors === undefined ? {} : { executors }) },
      sessionId,
    ),
});

/** Every new admission on the target, measured from the hold's receipt. */
export const admissionRejections = (
  harness: Harness,
  input: {
    readonly idleSessionId: string;
    readonly readySessionId: string;
    readonly workspaceId: string;
  },
) =>
  Effect.gen(function* () {
    const { database } = harness;
    const ready = yield* database.showSession(input.readySessionId);
    return yield* Effect.all([
      Effect.flip(createSession(database, input)),
      Effect.flip(startPiSession(database, input.idleSessionId)),
      Effect.flip(
        sendTurn(database, {
          expectedRevision: ready.session.revision,
          sessionId: input.readySessionId,
        }),
      ),
    ]);
  });
