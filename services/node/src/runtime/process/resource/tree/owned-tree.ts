import { spawn } from "node:child_process";

import { Effect, Predicate } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../../errors/index.js";

const WINDOWS_TREE_KILL_DEADLINE_MS = 750;
const PROCESS_REAP_DEADLINE_MS = 1000;

export type ProcessGroupKill = (
  processId: number,
  signal: NodeJS.Signals,
) => void;
type TerminationComplete = (failure?: NodeRuntimeError) => void;
type CancelTermination = () => void;
const noOperation = (): void => undefined;

export const processTreeCleanupFailure = (): NodeRuntimeError =>
  makeNodeRuntimeError(
    "resource_cleanup_failed",
    "The owned subprocess tree could not be terminated.",
  );

const killDirectChild = (child: ReturnType<typeof spawn>): void => {
  try {
    child.kill("SIGKILL");
  } catch {
    // The typed tree-cleanup failure remains authoritative.
  }
};

const spawnWindowsTreeKiller = (processId: number) =>
  spawn("taskkill", ["/pid", String(processId), "/T", "/F"], {
    stdio: "ignore",
    windowsHide: true,
  });

type WindowsTreeKiller = typeof spawnWindowsTreeKiller;

const killWindowsTreeKiller = (killer: ReturnType<typeof spawn>): void => {
  if (killer.exitCode !== null || killer.signalCode !== null) return;
  try {
    killer.kill("SIGKILL");
  } catch {
    // The owned child still receives the direct fallback below.
  }
};

const failWindowsTreeTermination = (
  child: ReturnType<typeof spawn>,
  killer: ReturnType<typeof spawn>,
  settle: (failure: NodeRuntimeError) => void,
): void => {
  killDirectChild(child);
  killWindowsTreeKiller(killer);
  settle(processTreeCleanupFailure());
};

const cancelWindowsTreeTermination =
  (
    child: ReturnType<typeof spawn>,
    killer: ReturnType<typeof spawn>,
  ): CancelTermination =>
  () => {
    killDirectChild(child);
    killWindowsTreeKiller(killer);
  };

export const beginWindowsTreeTermination = (input: {
  readonly child: ReturnType<typeof spawn>;
  readonly complete: TerminationComplete;
  readonly processId: number;
  readonly spawnTreeKiller?: WindowsTreeKiller;
}): CancelTermination => {
  const killer = (input.spawnTreeKiller ?? spawnWindowsTreeKiller)(
    input.processId,
  );
  let settled = false;
  const settle = (failure?: NodeRuntimeError): void => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    killer.off("error", onFailure);
    killer.off("exit", onExit);
    input.complete(failure);
  };
  const onFailure = (): void => {
    failWindowsTreeTermination(input.child, killer, settle);
  };
  const onExit = (code: null | number): void => {
    if (code === 0 || input.child.exitCode !== null) settle();
    else onFailure();
  };
  const timer = setTimeout(onFailure, WINDOWS_TREE_KILL_DEADLINE_MS);
  killer.once("error", onFailure);
  killer.once("exit", onExit);
  return cancelWindowsTreeTermination(input.child, killer);
};

const beginPosixTreeTermination = (input: {
  readonly child: ReturnType<typeof spawn>;
  readonly complete: TerminationComplete;
  readonly killProcessGroup: ProcessGroupKill;
  readonly processId: number;
}): CancelTermination => {
  try {
    input.killProcessGroup(-input.processId, "SIGKILL");
    input.complete();
  } catch (error) {
    if (Predicate.isObject(error) && error.code === "ESRCH") {
      input.complete();
    } else {
      killDirectChild(input.child);
      input.complete(processTreeCleanupFailure());
    }
  }
  return () => {
    killDirectChild(input.child);
  };
};

const beginOwnedProcessTreeTermination = (input: {
  readonly child: ReturnType<typeof spawn>;
  readonly complete: TerminationComplete;
  readonly killProcessGroup: ProcessGroupKill;
  readonly requireExitedLeaderProof: boolean;
}): CancelTermination => {
  const { child, complete, killProcessGroup, requireExitedLeaderProof } = input;
  const leaderExited = child.exitCode !== null || child.signalCode !== null;
  if (leaderExited && !requireExitedLeaderProof) {
    complete();
    return noOperation;
  }
  const processId = child.pid;
  if (processId === undefined) {
    complete(leaderExited ? undefined : processTreeCleanupFailure());
    return noOperation;
  }
  if (process.platform === "win32" && leaderExited) {
    complete(processTreeCleanupFailure());
    return noOperation;
  }
  return process.platform === "win32"
    ? beginWindowsTreeTermination({ child, complete, processId })
    : beginPosixTreeTermination({
        child,
        complete,
        killProcessGroup,
        processId,
      });
};

type ReapComplete = (failure?: NodeRuntimeError) => void;

/**
 * Captures the child-process close event from ownership establishment, before
 * termination can race an already-exited leader whose descendants keep its
 * stdio handles.
 */
class ProcessTreeCloseObservation {
  readonly #child: ReturnType<typeof spawn>;
  #closed = false;
  readonly #observers = new Set<() => void>();

  constructor(child: ReturnType<typeof spawn>) {
    this.#child = child;
    child.once("close", this.onClose);
  }

  get closed(): boolean {
    return this.#closed;
  }

  observe(observer: () => void): CancelTermination {
    if (this.#closed) {
      observer();
      return noOperation;
    }
    this.#observers.add(observer);
    return () => {
      this.#observers.delete(observer);
    };
  }

  release(): void {
    this.#child.off("close", this.onClose);
    this.#observers.clear();
  }

  private readonly onClose = (): void => {
    if (this.#closed) return;
    this.#closed = true;
    this.#observers.forEach((observer) => {
      observer();
    });
    this.#observers.clear();
  };
}

class ProcessTreeReapObserver {
  readonly #child: ReturnType<typeof spawn>;
  readonly #close: ProcessTreeCloseObservation;
  #closeObserved = false;
  #cancelCloseObservation: CancelTermination = noOperation;
  #cancelTermination: CancelTermination = noOperation;
  readonly #complete: ReapComplete;
  #failure: NodeRuntimeError | undefined;
  #settled = false;
  #terminationFinished = false;
  #timer: NodeJS.Timeout | undefined;

  constructor(
    child: ReturnType<typeof spawn>,
    close: ProcessTreeCloseObservation,
    complete: ReapComplete,
  ) {
    this.#child = child;
    this.#close = close;
    this.#complete = complete;
  }

  #finish(failure: NodeRuntimeError | undefined): void {
    if (this.#settled) return;
    this.#settled = true;
    if (this.#timer !== undefined) clearTimeout(this.#timer);
    this.#cancelCloseObservation();
    this.#complete(failure);
  }

  readonly onClose = (): void => {
    this.#closeObserved = true;
    if (this.#terminationFinished) this.#finish(this.#failure);
  };

  readonly onTermination = (failure?: NodeRuntimeError): void => {
    this.#failure = failure;
    this.#terminationFinished = true;
    if (this.#closeObserved || this.#close.closed) this.#finish(failure);
  };

  start(
    killProcessGroup: ProcessGroupKill,
    requireExitedLeaderProof: boolean,
  ): void {
    this.#cancelCloseObservation = this.#close.observe(this.onClose);
    this.#cancelTermination = beginOwnedProcessTreeTermination({
      child: this.#child,
      complete: this.onTermination,
      killProcessGroup,
      requireExitedLeaderProof,
    });
    if (!this.#settled) {
      this.#timer = setTimeout(() => {
        this.#cancelTermination();
        this.#finish(this.#failure ?? processTreeCleanupFailure());
      }, PROCESS_REAP_DEADLINE_MS);
    }
  }
}

export class OwnedProcessTreeTermination {
  readonly #child: ReturnType<typeof spawn>;
  readonly #close: ProcessTreeCloseObservation;
  readonly #killProcessGroup: ProcessGroupKill;
  readonly #requireExitedLeaderProof: boolean;
  #result: Promise<NodeRuntimeError | undefined> | undefined;

  constructor(
    child: ReturnType<typeof spawn>,
    killProcessGroup: ProcessGroupKill = process.kill,
    requireExitedLeaderProof = false,
  ) {
    this.#child = child;
    this.#close = new ProcessTreeCloseObservation(child);
    this.#killProcessGroup = killProcessGroup;
    this.#requireExitedLeaderProof = requireExitedLeaderProof;
  }

  run(): Promise<NodeRuntimeError | undefined> {
    if (this.#result !== undefined) return this.#result;
    const result = new Promise<NodeRuntimeError | undefined>((resolve) => {
      new ProcessTreeReapObserver(this.#child, this.#close, resolve).start(
        this.#killProcessGroup,
        this.#requireExitedLeaderProof,
      );
    }).finally(() => {
      this.#close.release();
    });
    this.#result = result;
    return result;
  }

  effect(): Effect.Effect<NodeRuntimeError | undefined> {
    return Effect.promise(() => this.run());
  }
}

export const awaitOwnedProcessTreeTermination = (
  child: ReturnType<typeof spawn>,
  killProcessGroup: ProcessGroupKill = process.kill,
): Effect.Effect<NodeRuntimeError | undefined> =>
  new OwnedProcessTreeTermination(child, killProcessGroup).effect();
