import type { RuntimeSchema } from "@maiaos/protocol";
import {
  MAIA_FEATURE_OPERATIONS,
  type MaiaFeatureOperationMethod,
  type MaiaFeatureRiskPolicy,
} from "@maiaos/protocol/feature-registry";
import { Effect } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../runtime/errors/index.js";

/** What one command does inside the Node's one immediate write transaction. */
export type KernelCommand<TInput, TResult> = {
  /** A new command: the revision check, the change, its event, the revision it advances and its receipt. */
  readonly apply: (input: TInput) => TResult;
  /** A command id already used: its recorded answer, or a conflict when the actor, operation or input differ; `undefined` for a new one. */
  readonly replay: (input: TInput) => TResult | undefined;
  /** For an operation that verifies in the transaction: checks the confirmed preview's binding, revision and expiry, and spends its one-time proof, on the transaction's own connection. */
  readonly verify?: (input: TInput) => void;
};

/**
 * One operation as the kernel runs it. `transact` runs its body in one
 * immediate transaction on the Node's connection, under its writer lock:
 * every write the body makes commits together, or none does.
 */
export type KernelOperation<TCaller, TInput, TResult> = {
  readonly authorize: (
    caller: TCaller,
    input: TInput,
  ) => Effect.Effect<void, NodeRuntimeError>;
  readonly method: MaiaFeatureOperationMethod;
  readonly parameters: RuntimeSchema<TInput>;
  readonly transact: (
    caller: TCaller,
    body: (command: KernelCommand<TInput, TResult>) => TResult,
  ) => Effect.Effect<TResult, NodeRuntimeError>;
  /**
   * Checks the preview binding a person confirmed; the kernel refuses an
   * operation whose policy asks for a confirmation and has none. A check
   * that reads nothing stored, such as a signature, runs before the
   * transaction. A one-time proof the store keeps is `"in-transaction"`:
   * the command's own `verify` checks and spends it after the lookup
   * misses, so a retry of a committed command replays its receipt instead
   * of meeting its spent proof.
   */
  readonly verify?:
    | "in-transaction"
    | ((
        caller: TCaller,
        input: TInput,
      ) => Effect.Effect<void, NodeRuntimeError>);
};

const POLICY_BY_METHOD: ReadonlyMap<string, MaiaFeatureRiskPolicy> = new Map(
  MAIA_FEATURE_OPERATIONS.map(({ method, policy }) => [method, policy]),
);

/** The registry's policy for the method; the kernel refuses a method it does not register. */
const policyOf = (method: string) => {
  const policy = POLICY_BY_METHOD.get(method);
  return policy === undefined
    ? Effect.fail(
        makeNodeRuntimeError(
          "command_not_implemented",
          `The operation registry does not name ${method}.`,
        ),
      )
    : Effect.succeed(policy);
};

const decode = <TInput>(schema: RuntimeSchema<TInput>, input: unknown) =>
  Effect.try({
    catch: () =>
      makeNodeRuntimeError(
        "frame_invalid",
        "The operation's parameters do not match the protocol schema.",
      ),
    try: () => schema.parse(input),
  });

const confirmationMissing = () =>
  makeNodeRuntimeError(
    "role_denied",
    "This operation needs a person's confirmation, and nothing here verifies one.",
  );

/**
 * Inside the transaction: a recorded command replays; a new one verifies
 * any proof it spends in the transaction, then applies. A failure anywhere
 * rolls the proof, the change, its event and its receipt back together.
 */
const lookUpThenWrite =
  <TInput, TResult>(input: TInput, verifiesInTransaction: boolean) =>
  (command: KernelCommand<TInput, TResult>): TResult => {
    const recorded = command.replay(input);
    if (recorded !== undefined) return recorded;
    if (verifiesInTransaction) {
      if (command.verify === undefined) throw confirmationMissing();
      command.verify(input);
    }
    return command.apply(input);
  };

/**
 * Runs one operation: authenticate the caller, decode the input strictly,
 * check the caller may run it, check it has the confirmation its policy
 * requires, then look the command up, verify any stored proof and write it
 * inside one transaction. Nothing before the transaction reads a receipt,
 * so a refused caller never learns whether a command id exists, and
 * concurrent retries of one command meet under the writer lock: the first
 * writes, the rest replay its receipt.
 */
export const kernelCall = Effect.fn("Kernel.call")(function* <
  TCaller,
  TInput,
  TResult,
>(
  operation: KernelOperation<TCaller, TInput, TResult>,
  request: {
    readonly authenticate: Effect.Effect<TCaller, NodeRuntimeError>;
    readonly input: unknown;
  },
): Effect.fn.Return<TResult, NodeRuntimeError> {
  const policy = yield* policyOf(operation.method);
  const caller = yield* request.authenticate;
  const input = yield* decode(operation.parameters, request.input);
  yield* operation.authorize(caller, input);
  const { verify } = operation;
  const confirms = policy.confirmation !== "none";
  if (confirms && verify === undefined)
    return yield* Effect.fail(confirmationMissing());
  if (confirms && typeof verify === "function") yield* verify(caller, input);
  return yield* operation.transact(
    caller,
    lookUpThenWrite(input, confirms && verify === "in-transaction"),
  );
});
