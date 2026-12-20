import { Deferred, Effect, FiberSet } from "effect";

import type { NodeRuntimeError } from "../../../../errors/index.js";
import {
  type ProcessCleanupOutcome,
  processResourcePolicy,
} from "../../contract/index.js";
import type { NativeProcessHostTransport } from "../bootstrap/index.js";

import { terminalOutcomeUnknown } from "./errors.js";
import type { PendingTerminal } from "./pending.js";

type TerminalFenceInput = {
  readonly cleanup: Effect.Effect<ProcessCleanupOutcome, NodeRuntimeError>;
  readonly fibers: FiberSet.FiberSet;
  /** Whether this Node left the tree to the helper, which then keeps it. */
  readonly leaseKept: () => boolean;
  readonly pending: PendingTerminal;
  readonly transport: Pick<
    NativeProcessHostTransport,
    "abortHelper" | "closeInput"
  >;
};

type TerminalFenceDeferreds = {
  readonly fenced: Deferred.Deferred<NodeRuntimeError>;
  readonly settled: Deferred.Deferred<true>;
  readonly settlementStarted: Deferred.Deferred<true>;
};

/**
 * Ends the authority of a Terminal once: the pending request fails, the
 * helper's input closes, and the Node waits for the tree's cleanup before it
 * aborts the helper, unless the helper keeps the tree under a lease.
 */
export class TerminalFence {
  readonly #cleanup: Effect.Effect<ProcessCleanupOutcome, NodeRuntimeError>;
  readonly #fenced: Deferred.Deferred<NodeRuntimeError>;
  readonly #fibers: FiberSet.FiberSet;
  readonly #leaseKept: () => boolean;
  readonly #pending: PendingTerminal;
  readonly #settled: Deferred.Deferred<true>;
  readonly #settlementStarted: Deferred.Deferred<true>;
  readonly #transport: Pick<
    NativeProcessHostTransport,
    "abortHelper" | "closeInput"
  >;

  private constructor(
    input: TerminalFenceInput,
    deferreds: TerminalFenceDeferreds,
  ) {
    this.#cleanup = input.cleanup;
    this.#fenced = deferreds.fenced;
    this.#fibers = input.fibers;
    this.#leaseKept = input.leaseKept;
    this.#pending = input.pending;
    this.#settled = deferreds.settled;
    this.#settlementStarted = deferreds.settlementStarted;
    this.#transport = input.transport;
  }

  static readonly make = (input: TerminalFenceInput) =>
    Effect.all({
      fenced: Deferred.make<NodeRuntimeError>(),
      settled: Deferred.make<true>(),
      settlementStarted: Deferred.make<true>(),
    }).pipe(Effect.map((deferreds) => new TerminalFence(input, deferreds)));

  /** Whether the fence already ended the Terminal's authority. */
  get isFenced(): Effect.Effect<boolean> {
    return Deferred.isDone(this.#fenced);
  }

  readonly fence = Effect.fn(
    "NativeProcessHostConnection.fenceTerminalAuthority",
  )(function* (this: TerminalFence) {
    return yield* Effect.uninterruptible(
      Effect.gen({ self: this }, function* () {
        const unknown = terminalOutcomeUnknown();
        const first = yield* Deferred.succeed(this.#fenced, unknown);
        if (first) {
          const worker = yield* FiberSet.run(
            this.#fibers,
            Effect.interruptible(this.#run()),
          );
          if (
            !(yield* Deferred.isDone(this.#settled)) &&
            worker.pollUnsafe() !== undefined
          ) {
            yield* this.#settle();
          }
        }
        yield* Deferred.await(this.#settled);
      }),
    );
  });

  readonly #run = Effect.fn("NativeProcessHostConnection.runTerminalFence")(
    function* (this: TerminalFence) {
      return yield* Effect.gen({ self: this }, function* () {
        this.#pending.fail(terminalOutcomeUnknown());
        yield* this.#transport.closeInput.pipe(
          Effect.timeoutOption(
            processResourcePolicy.terminalCloseAcknowledgementDeadline,
          ),
          Effect.ignore,
        );
        if (this.#leaseKept()) return;
        yield* Effect.result(
          this.#cleanup.pipe(
            Effect.timeoutOption(
              processResourcePolicy.terminalCloseAcknowledgementDeadline,
            ),
          ),
        );
      }).pipe(Effect.ensuring(this.#settle()));
    },
  );

  readonly #settle = Effect.fn(
    "NativeProcessHostConnection.settleTerminalFence",
  )(function* (this: TerminalFence) {
    return yield* Effect.uninterruptible(
      Effect.gen({ self: this }, function* () {
        const first = yield* Deferred.succeed(this.#settlementStarted, true);
        if (first) {
          if (!this.#leaseKept()) {
            yield* Effect.exit(this.#transport.abortHelper);
          }
          yield* Deferred.succeed(this.#settled, true);
        }
        yield* Deferred.await(this.#settled);
      }),
    );
  });
}
