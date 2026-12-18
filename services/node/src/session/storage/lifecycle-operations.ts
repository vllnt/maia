import type { DatabaseSync } from "node:sqlite";

import type {
  SessionPinResult,
  SessionRenameResult,
  SessionResumeResult,
  SessionSettingsSetResult,
  SessionStopResult,
} from "@maiaos/protocol";
import { DateTime, Effect, type Semaphore } from "effect";

import {
  asNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";
import type { PreviewProofs } from "../preview-proof/index.js";
import {
  makeSessionLaunchGate,
  type SessionLaunchGate,
  sessionRuntimePolicy,
} from "../runtime/index.js";

import {
  expireUsageLimitSnoozes,
  makeSessionInPlaceSwitch,
  resumeSession,
  type SessionLifecycleInput,
  setSessionUsageLimit,
  stopSession,
  stopSessionByNode,
} from "./lifecycle-command.js";
import {
  confirmSessionTools,
  pinSession,
  previewSessionTools,
  renameSession,
  type SessionPinInput,
  type SessionRenameInput,
  type SessionSettingsSetInput,
  setSessionSettings,
  switchSessionModel,
} from "./rename.js";

export type SessionLifecycleDatabaseOperations = {
  readonly confirmSessionTools: (
    input: Omit<Parameters<typeof confirmSessionTools>[1], "proofs">,
  ) => Effect.Effect<ReturnType<typeof confirmSessionTools>, NodeRuntimeError>;
  readonly expireUsageLimitSnoozes: Effect.Effect<void, NodeRuntimeError>;
  readonly inPlaceSwitch: ReturnType<typeof makeSessionInPlaceSwitch>;
  /** The launch work in flight before a runtime registers a Session; a stop or archive cancels it. */
  readonly launches: SessionLaunchGate;
  readonly pinSession: (
    input: SessionPinInput,
  ) => Effect.Effect<SessionPinResult, NodeRuntimeError>;
  readonly previewSessionTools: (
    input: Omit<Parameters<typeof previewSessionTools>[1], "proofs">,
  ) => Effect.Effect<ReturnType<typeof previewSessionTools>, NodeRuntimeError>;
  readonly renameSession: (
    input: SessionRenameInput,
  ) => Effect.Effect<SessionRenameResult, NodeRuntimeError>;
  readonly resumeSession: (
    input: Parameters<typeof resumeSession>[1],
  ) => Effect.Effect<SessionResumeResult, NodeRuntimeError>;
  readonly setSessionSettings: (
    input: SessionSettingsSetInput,
  ) => Effect.Effect<SessionSettingsSetResult, NodeRuntimeError>;
  readonly setSessionUsageLimit: (
    input: Parameters<typeof setSessionUsageLimit>[1],
  ) => Effect.Effect<ReturnType<typeof setSessionUsageLimit>, NodeRuntimeError>;
  readonly stopSession: (
    input: SessionLifecycleInput,
  ) => Effect.Effect<SessionStopResult, NodeRuntimeError>;
  /** A stop the Node makes on its own; see `stopSessionByNode`. */
  readonly stopSessionByNode: (
    input: Omit<SessionLifecycleInput, "requestDigest">,
  ) => Effect.Effect<SessionStopResult, NodeRuntimeError>;
  /** An in-place switch of the model alone whose preview the caller checked: see `switchSessionModel`. */
  readonly switchSessionModel: (
    input: SessionSettingsSetInput,
  ) => Effect.Effect<ReturnType<typeof switchSessionModel>, NodeRuntimeError>;
};

const withWrite = <TValue>(
  semaphore: Semaphore.Semaphore,
  message: string,
  operation: (recordedAt: string) => TValue,
): Effect.Effect<TValue, NodeRuntimeError> =>
  semaphore.withPermit(
    Effect.gen(function* () {
      const recordedAt = DateTime.formatIso(yield* DateTime.now);
      return yield* Effect.try({
        catch: (error) => asNodeRuntimeError(error, "storage_failed", message),
        try: () => operation(recordedAt),
      });
    }),
  );

/** One Session write, serialized with every other storage write. */
const persisted =
  (database: DatabaseSync, semaphore: Semaphore.Semaphore) =>
  <TInput, TResult>(
    noun: string,
    write: (
      database: DatabaseSync,
      input: TInput,
      recordedAt: string,
    ) => TResult,
  ) =>
  (input: TInput) =>
    withWrite(
      semaphore,
      `The Maia session ${noun} could not be persisted.`,
      (at) => write(database, input, at),
    );

const makeToolChangeOperations = (
  database: DatabaseSync,
  semaphore: Semaphore.Semaphore,
  proofs: PreviewProofs,
): Pick<
  SessionLifecycleDatabaseOperations,
  "confirmSessionTools" | "previewSessionTools"
> => ({
  confirmSessionTools: persisted(database, semaphore)(
    "tool set change",
    (into, input, at) => confirmSessionTools(into, { ...input, proofs }, at),
  ),
  previewSessionTools: (input) =>
    withWrite(semaphore, "The Session tool set could not be previewed.", (at) =>
      previewSessionTools(database, { ...input, proofs }, at),
    ),
});

type SessionLifecyclePolicy = {
  readonly maximumActiveSessions?: number;
  readonly proofs: PreviewProofs;
};

/** Session lifecycle and settings, serialized with every other storage write. */
export const makeSessionLifecycleDatabaseOperations = (
  database: DatabaseSync,
  semaphore: Semaphore.Semaphore,
  policy: SessionLifecyclePolicy,
): SessionLifecycleDatabaseOperations => {
  const max =
    policy.maximumActiveSessions ?? sessionRuntimePolicy.maximumActiveSessions;
  const write = persisted(database, semaphore);
  const run = <T>(m: string, f: (at: string) => T) =>
    withWrite(semaphore, m, f);
  return {
    ...makeToolChangeOperations(database, semaphore, policy.proofs),
    expireUsageLimitSnoozes: run("Session snoozes could not expire.", (at) => {
      expireUsageLimitSnoozes(database, at);
    }),
    inPlaceSwitch: makeSessionInPlaceSwitch(database, run, max),
    launches: makeSessionLaunchGate(),
    pinSession: write("pin", pinSession),
    renameSession: write("rename", renameSession),
    resumeSession: write("resume", (into, input, at) =>
      resumeSession(into, { ...input, maximumActiveSessions: max }, at),
    ),
    setSessionSettings: write("settings change", setSessionSettings),
    setSessionUsageLimit: write("usage limit change", setSessionUsageLimit),
    stopSession: write("stop", stopSession),
    stopSessionByNode: write("stop", stopSessionByNode),
    switchSessionModel: write("model switch", switchSessionModel),
  };
};
