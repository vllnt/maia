import { CliArgumentError } from "../command-line/arguments.js";
import type { CommandContext } from "../command-line/context.js";
import { writeNodeResult } from "../command-line/output.js";
import type { CliNodeResult } from "../local-node/client.js";

import {
  readPortLease,
  readPortList,
  readPortRelease,
  readPortRenew,
} from "./input.js";
import type { PortLeaseCliResult } from "./output/index.js";

const run = async <TInput>(
  operation:
    ((input: TInput) => Promise<CliNodeResult<PortLeaseCliResult>>) | undefined,
  input: TInput,
  context: CommandContext,
): Promise<number> => {
  if (operation === undefined) throw new Error("Missing port lease client.");
  return writeNodeResult(await operation(input), context, (value) => ({
    command: value.method,
    result: value,
  }));
};

type PortAction = (
  rest: readonly string[],
  context: CommandContext,
) => Promise<number>;

const actions: ReadonlyMap<string, PortAction> = new Map<string, PortAction>([
  [
    "lease",
    (rest, context) =>
      run(context.dependencies.acquirePortLease, readPortLease(rest), context),
  ],
  [
    "list",
    (rest, context) =>
      run(context.dependencies.listPortLeases, readPortList(rest), context),
  ],
  [
    "release",
    (rest, context) =>
      run(
        context.dependencies.releasePortLease,
        readPortRelease(rest),
        context,
      ),
  ],
  [
    "renew",
    (rest, context) =>
      run(context.dependencies.renewPortLease, readPortRenew(rest), context),
  ],
]);

/** `maia port lease|renew|release|list`: advisory TCP port leases. */
export const runPortCommand = (
  tokens: readonly string[],
  context: CommandContext,
): Promise<number> => {
  const [action = "", ...rest] = tokens;
  const selected = actions.get(action);
  if (selected === undefined)
    throw new CliArgumentError(
      "Usage: maia port lease|renew|release|list. Use 'maia help port' for options.",
    );
  return selected(rest, context);
};
