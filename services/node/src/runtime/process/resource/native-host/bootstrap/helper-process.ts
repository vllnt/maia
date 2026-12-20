import { type ChildProcessByStdio, spawn } from "node:child_process";
import type { Readable, Writable } from "node:stream";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import * as NodeStream from "@effect/platform-node-shared/NodeStream";
import { Effect } from "effect";

import {
  asNodeRuntimeError,
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../../../errors/index.js";
import type {
  ProcessTreeContainment,
  RegisteredProcessResourceLaunchRequest,
} from "../../contract/index.js";
import type { NativeProcessHostArtifactLease } from "../artifact/index.js";
import { linuxHelperContainment } from "../linux/index.js";

import type {
  NativeProcessHostHelperExit,
  NativeProcessHostTransport,
} from "./bootstrap.js";
import { helperEnvironment, type HelperLaunch } from "./helper-environment.js";

export type PosixHelper = ChildProcessByStdio<Writable, Readable, null>;

const bootstrapError = (message: string): NodeRuntimeError =>
  makeNodeRuntimeError("transport_failed", message);

// Node Writable streams emit an `error` event and invoke the write callback.
// The callback below owns the typed transport failure; this
// listener prevents the duplicate EPIPE event from escaping Effect as an
// uncaught exception when the helper wins a shutdown race.
const observeHelperInputError = (): void => undefined;

const removeSpawnListeners = (
  child: PosixHelper,
  onError: () => void,
  onSpawn: () => void,
): void => {
  child.off("error", onError);
  child.off("spawn", onSpawn);
};

export const killHelper = (child: PosixHelper): void => {
  if (child.exitCode === null && child.signalCode === null) {
    child.kill("SIGKILL");
  }
};

export type SpawnHelperInput = {
  readonly artifact: NativeProcessHostArtifactLease;
  readonly attachmentDescriptor?: number;
  readonly detached: boolean;
  readonly launch: HelperLaunch;
  readonly targetDescriptor: number;
};

const spawnChild = (input: SpawnHelperInput): PosixHelper =>
  spawn(input.artifact.path, [], {
    detached: input.detached,
    env: helperEnvironment(input.artifact, input.launch),
    shell: false,
    stdio: [
      "pipe",
      "pipe",
      "ignore",
      input.artifact.descriptor,
      input.targetDescriptor,
      input.attachmentDescriptor ?? "ignore",
    ],
  }) as PosixHelper;

export const spawnHelper = (
  input: SpawnHelperInput,
): Effect.Effect<PosixHelper, NodeRuntimeError> =>
  Effect.callback((resume) => {
    const child = spawnChild(input);
    child.stdin.on("error", observeHelperInputError);
    const onError = (): void => {
      removeSpawnListeners(child, onError, onSpawn);
      resume(
        Effect.fail(bootstrapError("The native process host failed to start.")),
      );
    };
    const onSpawn = (): void => {
      removeSpawnListeners(child, onError, onSpawn);
      resume(Effect.succeed(child));
    };
    child.once("error", onError);
    child.once("spawn", onSpawn);
    return Effect.sync(() => {
      removeSpawnListeners(child, onError, onSpawn);
      killHelper(child);
    });
  });

const helperExit = (
  child: PosixHelper,
): Effect.Effect<NativeProcessHostHelperExit, NodeRuntimeError> =>
  Effect.callback((resume) => {
    if (child.exitCode !== null || child.signalCode !== null) {
      resume(
        Effect.succeed({ code: child.exitCode, signal: child.signalCode }),
      );
      return;
    }
    const onError = (): void => {
      child.off("error", onError);
      child.off("exit", onExit);
      resume(Effect.fail(bootstrapError("The native process host failed.")));
    };
    const onExit = (code: null | number, signal: null | string): void => {
      child.off("error", onError);
      child.off("exit", onExit);
      resume(Effect.succeed({ code, signal }));
    };
    child.once("error", onError);
    child.once("exit", onExit);
    return Effect.sync(() => {
      child.off("error", onError);
      child.off("exit", onExit);
    });
  });

const writeHelper = (
  child: PosixHelper,
  bytes: Uint8Array,
): Effect.Effect<void, NodeRuntimeError> =>
  Effect.callback((resume) => {
    child.stdin.write(Buffer.from(bytes), (error) => {
      resume(
        error === null || error === undefined
          ? Effect.void
          : Effect.fail(bootstrapError("The process-host write failed.")),
      );
    });
  });

type ListenerResume = (effect: Effect.Effect<void, NodeRuntimeError>) => void;

class SerializedHelperListener {
  readonly #accept: (chunk: Uint8Array) => void;
  readonly #child: PosixHelper;
  #listening = true;
  readonly #resume: ListenerResume;

  constructor(
    child: PosixHelper,
    accept: (chunk: Uint8Array) => void,
    resume: ListenerResume,
  ) {
    this.#accept = accept;
    this.#child = child;
    this.#resume = resume;
  }

  start(): void {
    this.#child.stdout.on("data", this.#onData);
    this.#child.stdout.once("end", this.#onEnd);
    this.#child.stdout.once("error", this.#onError);
    if (this.#child.stdout.readableEnded) this.#onEnd();
  }

  stop(): void {
    this.#listening = false;
    this.#child.stdout.off("data", this.#onData);
    this.#child.stdout.off("end", this.#onEnd);
    this.#child.stdout.off("error", this.#onError);
  }

  readonly #onData = (chunk: Buffer): void => {
    try {
      this.#accept(chunk);
    } catch (error) {
      this.#complete(
        Effect.fail(
          asNodeRuntimeError(
            error,
            "transport_failed",
            "The process-host output failed validation.",
          ),
        ),
      );
    }
  };

  readonly #onEnd = (): void => {
    this.#complete(Effect.void);
  };

  readonly #onError = (error: unknown): void => {
    this.#complete(
      Effect.fail(
        asNodeRuntimeError(
          error,
          "transport_failed",
          "The process-host output failed.",
        ),
      ),
    );
  };

  #complete(effect: Effect.Effect<void, NodeRuntimeError>): void {
    if (!this.#listening) return;
    this.stop();
    this.#resume(effect);
  }
}

const listenHelper = (
  child: PosixHelper,
  accept: (chunk: Uint8Array) => void,
): Effect.Effect<void, NodeRuntimeError> =>
  Effect.callback((resume) => {
    const listener = new SerializedHelperListener(child, accept, resume);
    listener.start();
    return Effect.sync(() => {
      listener.stop();
    });
  });

/** What the helper's containment record takes from the vouched launch. */
export type HelperContainmentInput = {
  readonly artifact: Pick<NativeProcessHostArtifactLease, "targetTriple">;
  /** The cgroup the helper joins before the Node sends it a frame. */
  readonly placement?: string;
  readonly request: Pick<RegisteredProcessResourceLaunchRequest, "owner">;
};

/**
 * The macOS helper leads its own process group and spawns an ordinary target
 * into it; a terminal target gets a group of its own, so it records nothing.
 */
const helperContainment = (
  child: PosixHelper,
  input: HelperContainmentInput,
): Effect.Effect<ProcessTreeContainment | undefined> => {
  const processId = child.pid;
  if (processId === undefined) return Effect.succeed(void 0);
  if (input.artifact.targetTriple.startsWith("linux-"))
    return linuxHelperContainment(input.placement).pipe(
      Effect.provide(NodeFileSystem.layer),
    );
  return Effect.succeed(
    input.artifact.targetTriple === "darwin-arm64" &&
      input.request.owner.kind !== "interactive-terminal"
      ? { kind: "darwin_process_group", processGroupId: processId }
      : void 0,
  );
};

/** Whether the scope that releases the helper leaves it running. */
export type HelperKeep = { kept: boolean };

export const helperTransport = (
  child: PosixHelper,
  input: HelperContainmentInput,
  keep: HelperKeep,
): NativeProcessHostTransport => ({
  abortHelper: Effect.sync(() => {
    killHelper(child);
  }),
  closeInput: Effect.sync(() => {
    if (!child.stdin.destroyed && !child.stdin.writableEnded) child.stdin.end();
  }),
  containment: helperContainment(child, input),
  exit: helperExit(child),
  keep: Effect.sync(() => {
    keep.kept = true;
  }),
  listenSerialized: (accept) => listenHelper(child, accept),
  read: NodeStream.fromReadable({
    evaluate: () => child.stdout,
    onError: (error) =>
      asNodeRuntimeError(
        error,
        "transport_failed",
        "The process-host output failed.",
      ),
  }),
  write: (bytes) => writeHelper(child, bytes),
});
