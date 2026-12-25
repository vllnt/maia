import { Effect } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../../runtime/errors/index.js";
import type {
  ManagedOrdinaryProcess,
  ProcessResourceOwner,
} from "../../../runtime/process/resource/contract/index.js";

import type { CodexJsonLineTransport } from "./json-line-transport.js";
import { type CodexProbeFailure, noOperation } from "./json-route.js";
import type { CodexInitializeResult } from "./protocol.js";

export type CodexCommand = {
  readonly executable: string;
  readonly handleCleanupFailure?: CleanupFailureHandler;
  readonly prefixArguments: readonly string[];
  readonly workingDirectory: string;
};

export type CodexProcessOwner = ProcessResourceOwner & {
  readonly commandId: string;
  readonly kind: "codex-probe";
};

export type CleanupFailureHandler = (
  failure: NodeRuntimeError,
) => Effect.Effect<void>;

export type CodexOwnedProcess = {
  readonly handleCleanupFailure: CleanupFailureHandler;
  readonly process: ManagedOrdinaryProcess;
  readonly transport: CodexJsonLineTransport;
};

export type CodexHandshakeResult = CodexInitializeResult & {
  readonly executableVersion: string;
};

export const codexProbeEnvironment = (): NodeJS.ProcessEnv => {
  const environment: NodeJS.ProcessEnv = {};
  const keys = [
    "CODEX_HOME",
    "HOME",
    "LANG",
    "LC_ALL",
    "LOCALAPPDATA",
    "PATH",
    "SystemRoot",
    "TEMP",
    "TMP",
    "TMPDIR",
    "USERPROFILE",
  ] as const;
  keys.forEach((key) => {
    const value = process.env[key];
    if (value !== undefined) environment[key] = value;
  });
  return environment;
};

const escalateCleanupFailure: CleanupFailureHandler = (failure) =>
  Effect.logFatal(
    "maia.node.codex_process_cleanup_failed",
    new Map<string, unknown>([["code", failure.code]]),
  ).pipe(
    Effect.andThen(
      Effect.sync(() => {
        try {
          process.kill(process.pid, "SIGTERM");
        } catch {
          // The fatal local diagnostic already records the failed escalation.
        }
      }),
    ),
  );

export const makeCleanupFailureHandler = (
  command: CodexCommand,
): CleanupFailureHandler => {
  const handle = command.handleCleanupFailure ?? escalateCleanupFailure;
  let handled = false;
  return (failure) =>
    Effect.suspend(() => {
      if (handled) return Effect.void;
      handled = true;
      return handle(failure);
    });
};

export class ProcessObserver<TValue> {
  readonly #resume: (effect: Effect.Effect<TValue, CodexProbeFailure>) => void;
  #settled = false;

  constructor(
    resume: (effect: Effect.Effect<TValue, CodexProbeFailure>) => void,
    private readonly onFinish: () => void = noOperation,
  ) {
    this.#resume = resume;
  }

  get settled(): boolean {
    return this.#settled;
  }

  finish(effect: Effect.Effect<TValue, CodexProbeFailure>): void {
    if (this.#settled) return;
    this.#settled = true;
    this.onFinish();
    this.#resume(effect);
  }
}

export const releaseOwned = Effect.fn("CodexProbe.releaseProcess")(function* (
  owned: CodexOwnedProcess,
) {
  const cleanup = yield* owned.process.terminate;
  if (cleanup.state !== "clean") {
    const failure = makeNodeRuntimeError(
      "resource_cleanup_failed",
      "The Codex process tree cleanup outcome is unknown.",
    );
    yield* owned.handleCleanupFailure(failure);
    return yield* Effect.fail(failure);
  }
});
