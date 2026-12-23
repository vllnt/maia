import { Effect } from "effect";

import {
  asNodeRuntimeError,
  type NodeRuntimeError,
} from "../../../../errors/index.js";

import { bootstrapError, type PosixHelper } from "./handle.js";

export const writeHelper = (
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

export const listenHelper = (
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
