import type {
  LocalNodeCallMethod,
  LocalNodeCallParameters,
  LocalNodeCallResult,
} from "@maiaos/sdk";

import type { CliNodeOperations } from "./client.js";
import type { CliNodeEffect } from "./node-operation/index.js";

/** One typed call of a descriptor-bound Node operation. */
export type CliNodeCall = <TMethod extends LocalNodeCallMethod>(
  method: TMethod,
  parameters: LocalNodeCallParameters<TMethod>,
) => CliNodeEffect<LocalNodeCallResult<TMethod>>;

const commandIdOf = (parameters: unknown): string | undefined => {
  const commandId: unknown =
    typeof parameters === "object" && parameters !== null
      ? Reflect.get(parameters, "commandId")
      : undefined;
  return typeof commandId === "string" ? commandId : undefined;
};

/**
 * The SDK's typed call through this command's Node: a command's unknown
 * outcome names its command ID to reconcile.
 */
export const makeCallClient = (
  node: CliNodeOperations,
): { readonly call: CliNodeCall } => ({
  call: (method, parameters) => {
    const commandId = commandIdOf(parameters);
    return node.runNodeClientOperation(
      (client, options) => client.call(method, parameters, options),
      commandId === undefined ? undefined : { commandId },
    );
  },
});
