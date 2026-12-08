import {
  coordinatorToolDefinitions,
  type CoordinatorToolOperation,
  type LocalNodeRequestMethod,
  type LocalNodeRequestOptions,
  localNodeRequestPayloadSchema,
  type WorkerToolDefinition,
  workerToolDefinitions,
} from "@maiaos/sdk";
import { Effect, Predicate } from "effect";

import {
  type CliMutationRecovery,
  type CliNodeEffect,
  type CliNodeOperations,
  invalidNodeInput,
} from "../local-node/index.js";

/** One coordinator tool call: check the arguments, then run one SDK operation. */
export type CoordinatorCall = (
  node: CliNodeOperations,
  input: unknown,
) => CliNodeEffect<unknown>;

/** What a call reads of a tool: the operation and the SDK operation its feature descriptor binds. */
type CallTool = Pick<WorkerToolDefinition, "operation" | "sdkOperation">;

/** A mutation whose outcome is unknown reports its command id for reconciliation. */
const recoveryOf = (input: unknown): CliMutationRecovery | undefined =>
  Predicate.hasProperty(input, "commandId") &&
  Predicate.isString(input.commandId)
    ? { commandId: input.commandId }
    : undefined;

/**
 * The SDK operations that take a single options argument, so a tool may omit
 * its arguments or send `{}`. The status tool also carries optional detail.
 */
const OPTIONS_ONLY: ReadonlySet<string> = new Set(["showNodeUpdate", "status"]);

const sdkArguments = (
  { operation, sdkOperation }: CallTool,
  parameters: unknown,
  options: LocalNodeRequestOptions,
): readonly unknown[] => {
  if (sdkOperation === "call") return [operation, parameters, options];
  if (
    sdkOperation === "status" &&
    Predicate.hasProperty(parameters, "hostHealth") &&
    (parameters.hostHealth === true || parameters.hostHealth === "pressure")
  )
    return [{ ...options, hostHealth: parameters.hostHealth }];
  return OPTIONS_ONLY.has(sdkOperation) ? [options] : [parameters, options];
};

/** Every operation of the SDK's Effect client returns an Effect that needs no service. */
const isSdkEffect = (
  value: unknown,
): value is Effect.Effect<unknown, unknown> => Effect.isEffect(value);

/**
 * The SDK operation the tool's feature descriptor binds, run on a client with
 * the checked parameters. A descriptor that names no client operation is a
 * defect that names the tool.
 */
export const bindSdkOperation =
  (tool: CallTool) =>
  (
    client: object,
    parameters: unknown,
    options: LocalNodeRequestOptions,
  ): Effect.Effect<unknown, unknown> => {
    const operation: unknown = Reflect.get(client, tool.sdkOperation);
    if (typeof operation !== "function")
      return Effect.die(
        new Error(
          `The SDK client has no ${tool.sdkOperation} for ${tool.operation}.`,
        ),
      );
    const result: unknown = Reflect.apply(
      operation,
      client,
      sdkArguments(tool, parameters, options),
    );
    return isSdkEffect(result)
      ? result
      : Effect.die(
          new Error(
            `The SDK operation ${tool.sdkOperation} for ${tool.operation} returned no Effect.`,
          ),
        );
  };

/**
 * The parameters a call hands the SDK: the schema's validated copy, and for
 * a `session.resume` the parent claim as the caller handed it. The SDK's
 * request boundary admits a claim by identity, as the supervised resume path
 * made it, so it refuses a copy; the schema checked the claim's shape and
 * changes no field of it.
 */
const handedOver = (
  { operation }: CallTool,
  checked: unknown,
  input: unknown,
): unknown =>
  operation === "session.resume" &&
  Predicate.isObject(checked) &&
  Predicate.hasProperty(input, "parent") &&
  input.parent !== undefined
    ? { ...checked, parent: input.parent }
    : checked;

/** The protocol checks the arguments before any Node discovery, then the descriptor's SDK operation runs. */
const callFor = (tool: CallTool): CoordinatorCall => {
  const run = bindSdkOperation(tool);
  return (node, input) => {
    const payload = localNodeRequestPayloadSchema.safeParse({
      method: tool.operation,
      parameters:
        input === undefined && OPTIONS_ONLY.has(tool.sdkOperation) ? {} : input,
    });
    return payload.success
      ? node.runNodeClientOperation(
          (client, options) =>
            run(
              client,
              handedOver(tool, payload.data.parameters, input),
              options,
            ),
          recoveryOf(input),
        )
      : invalidNodeInput(payload.error);
  };
};

const callsOf = <TOperation extends LocalNodeRequestMethod>(
  tools: readonly (CallTool & { readonly operation: TOperation })[],
): ReadonlyMap<TOperation, CoordinatorCall> =>
  new Map(
    tools.map((tool): [TOperation, CoordinatorCall] => [
      tool.operation,
      callFor(tool),
    ]),
  );

/**
 * Each coordinator tool's call, bound from its feature descriptor: one entry
 * per tool and nothing written by hand, so a tool added to the registry has its
 * call. `calls.test.ts` proves each call runs the descriptor's SDK operation.
 */
export const COORDINATOR_CALLS: ReadonlyMap<
  CoordinatorToolOperation,
  CoordinatorCall
> = callsOf(coordinatorToolDefinitions());

/** Each coordinator tool on `node`'s Node, as `node` reaches it. */
export const callCoordinator =
  (node: CliNodeOperations) =>
  (
    operation: CoordinatorToolOperation,
    input: unknown,
  ): CliNodeEffect<unknown> => {
    const call = COORDINATOR_CALLS.get(operation);
    return call === undefined
      ? Effect.die(new Error(`No SDK call for ${operation}.`))
      : call(node, input);
  };

/**
 * The calls of every Session role follow the protocol role table, including
 * the context read and the mailbox. The orchestrator's tools are a superset of
 * the worker's; the server lists the ones of the credential's own role.
 */
export const WORKER_CALLS: ReadonlyMap<
  LocalNodeRequestMethod,
  CoordinatorCall
> = callsOf(workerToolDefinitions("orchestrator"));
