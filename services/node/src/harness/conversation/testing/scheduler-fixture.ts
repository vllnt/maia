import type { Turn } from "@maiaos/protocol";
import { Deferred, Effect, type Scope } from "effect";

import type { NodeRuntimeError } from "../../../runtime/errors/index.js";
import type { SessionRuntimeAdmission } from "../../../session/runtime/index.js";
import type { ExecutorSessionActivationInput } from "../executor.js";
import {
  makeConversationRuntimeService,
  type SessionConversation,
} from "../scheduler.js";

/** A dispatching turn in the executor Session. */
export const turn: Turn = {
  createdAt: "2026-01-01T00:00:00.000Z",
  id: "turn_executor",
  input: { text: "review the diff", type: "text" },
  revision: "1",
  schemaVersion: 1,
  sessionId: "session_executor",
  sessionRevision: "1",
  state: "dispatching",
  updatedAt: "2026-01-01T00:00:00.000Z",
};

/** The ledger callbacks a runtime recorded, and the signal that ends the wait. */
export type Harness = {
  readonly callbacks: string[];
  readonly done: Deferred.Deferred<true>;
};

/** Appends each entry to the callbacks, and signals `done` on one that starts with `finishOn`. */
const ledger = (harness: Harness, finishOn: string) => (entry: string) =>
  Effect.sync(() => harness.callbacks.push(entry)).pipe(
    Effect.andThen(
      entry.startsWith(finishOn)
        ? Deferred.succeed(harness.done, true)
        : Effect.void,
    ),
    Effect.asVoid,
  );

/** The turn callbacks: claim `pending` in order and record every report. */
const turnCallbacks = (
  record: ReturnType<typeof ledger>,
  pending: Turn[],
): ExecutorSessionActivationInput["turns"] => ({
  beforeDispatch: () => Effect.void,
  claimNext: () => Effect.sync(() => pending.shift()),
  onCompleted: ({ responseText }) => record(`turn.completed:${responseText}`),
  onFailed: ({ reason, state }) => record(`turn.failed:${reason}:${state}`),
  onInterrupted: () => record("turn.interrupted"),
  onStarted: ({ nativeTurnId, runtimeTurnId }) =>
    record(
      `turn.started:${runtimeTurnId}${nativeTurnId === undefined ? "" : `:${nativeTurnId}`}`,
    ),
});

/** An activation whose turn ledger records into `harness`, and signals `done` on the entry that starts with `finishOn`. */
export const activation = (
  harness: Harness,
  finishOn: string,
  queued: readonly Turn[] = [turn],
): ExecutorSessionActivationInput => {
  const record = ledger(harness, finishOn);
  return {
    access: "read",
    activationAttemptId: "launching:attempt_executor",
    commandId: "command_executor",
    executor: { connectionId: "connection_01", kind: "codex-cli" },
    nodePrivateRoot: "/private/maia",
    onExhausted: (cause) => record(`activation.exhausted:${cause.code}`),
    onFailed: (reason) => record(`activation.failed:${reason}`),
    onStarted: (binding) =>
      record(`activation.started:${binding.runtimeThreadId}`),
    request: { kind: "start" },
    runtimeDirectory: "/private/run/maia/0000000000000000",
    sessionId: "session_executor",
    turns: turnCallbacks(record, [...queued]),
    workingDirectory: "/repositories/executor",
    workspaceId: "workspace_executor",
  };
};

/** A live conversation over `prompt`. */
export const conversation = (
  prompt: SessionConversation["prompt"],
): SessionConversation => ({
  binding: { runtimeSessionId: "thread_01", runtimeThreadId: "thread_01" },
  failure: Effect.never,
  prompt,
});

/** The conversation runtime service over `open`. */
export const service = (
  open: () => Effect.Effect<SessionConversation, NodeRuntimeError, Scope.Scope>,
  extra: { readonly admission?: SessionRuntimeAdmission } = {},
) =>
  makeConversationRuntimeService<ExecutorSessionActivationInput>(
    {
      executableVersion: "0.153.4",
      openConversation: open,
      runtimeName: "test_executor",
    },
    { ...extra, requestIdFor: (turnId) => `executor.${turnId}` },
  );

/** An empty recording state. */
export const harness = Effect.gen(function* () {
  return { callbacks: [], done: yield* Deferred.make<true>() };
});
