import { Deferred, Effect } from "effect";

import type { NodeRuntimeError } from "../../../../errors/index.js";
import type { ProcessHostTerminalAcknowledgement } from "../protocol/index.js";

export type PendingAcknowledgement = Deferred.Deferred<
  ProcessHostTerminalAcknowledgement,
  NodeRuntimeError
>;

/** The one Terminal request that still awaits its acknowledgement. */
export class PendingTerminal {
  #pending?: PendingAcknowledgement;

  get occupied(): boolean {
    return this.#pending !== undefined;
  }

  hold(pending: PendingAcknowledgement): void {
    this.#pending = pending;
  }

  /** Leaves the slot to the next request, unless that request already took it. */
  release(pending: PendingAcknowledgement): void {
    if (this.#pending === pending) {
      this.#pending = undefined;
    }
  }

  /** Answers the pending request; false when no request awaits an answer. */
  complete(acknowledgement: ProcessHostTerminalAcknowledgement): boolean {
    const pending = this.#pending;
    if (pending === undefined) return false;
    this.#pending = undefined;
    Deferred.doneUnsafe(pending, Effect.succeed(acknowledgement));
    return true;
  }

  fail(error: NodeRuntimeError): void {
    const pending = this.#pending;
    if (pending === undefined) return;
    this.#pending = undefined;
    Deferred.doneUnsafe(pending, Effect.fail(error));
  }
}
