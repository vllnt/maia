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
  /** Checks the preview binding a person confirmed; the kernel refuses an operation whose policy asks for a confirmation and has none. */
  readonly verify?: (
    caller: TCaller,
    input: TInput,
  ) => Effect.Effect<void, NodeRuntimeError>;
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
 * Runs one operation: authenticate the caller, decode the input strictly,
 * check the caller may run it, verify any confirmation its policy requires, then look the
 * command up and write it inside one transaction. Nothing before the
 * transaction reads a receipt, so a refused caller never learns whether a
 * command id exists, and concurrent retries of one command meet under the
 * writer lock: the first writes, the rest replay its receipt.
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
  if (policy.confirmation !== "none") {
    if (operation.verify === undefined)
      return yield* Effect.fail(confirmationMissing());
    yield* operation.verify(caller, input);
  }
  return yield* operation.transact(
    caller,
    (command) => command.replay(input) ?? command.apply(input),
  );
});
