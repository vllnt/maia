import type { LocalNodeCallResult } from "@maiaos/sdk";
import type * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";

import {
  cell,
  type OutputContext,
  writeNodeResult,
} from "../command-line/emit/index.js";
import {
  CliArgumentError,
  parseOptions,
  requirePositionals,
} from "../command-line/input/index.js";
import type { CliNodeCall } from "../local-node/index.js";

/** What `source-control status` needs of the CLI's context, kept structural so this file stays out of the command-tree cycle. */
type StatusContext = OutputContext & {
  readonly dependencies: { readonly call?: CliNodeCall };
};

type Status = LocalNodeCallResult<"source-control.status">;
type Provider = Status["providers"][number];

/** One provider: its label and state, its CLI and version, each account, then the fix. */
const providerLines = (provider: Provider): readonly string[] => {
  if (provider.support === "not_supported")
    return [`${provider.label}\tnot supported yet`];
  const tool = [provider.tool.command, provider.tool.version]
    .filter((part) => part !== undefined)
    .join(" ");
  return [
    `${provider.label}\t${provider.state}\t${tool}`,
    ...provider.accounts.map(
      ({ active, host, login, scopes }) =>
        `  ${login}@${host}${active ? " (active)" : ""}${
          scopes.length === 0 ? "" : `\t${scopes.join(",")}`
        }`,
    ),
    ...(provider.reason === undefined ? [] : [`  ${cell(provider.reason)}`]),
    ...(provider.command === undefined ? [] : [`  Fix: ${provider.command}`]),
  ];
};

const statusText = ({ providers }: Status): string =>
  providers.length === 0
    ? "No source-control provider on this Node.\n"
    : `${providers.flatMap(providerLines).join("\n")}\n`;

/**
 * `maia source-control status`: each source-control provider the Node reads
 * through the person's own CLI, where it stands and the one command that
 * fixes it. The Node reads the CLI's status, never a token.
 */
export const runSourceControlStatus = (
  tokens: readonly string[],
  context: StatusContext,
): Effect.Effect<number, never, SecureRandom.SecureRandom> => {
  requirePositionals(parseOptions(tokens, new Set()).positionals, 0);
  const { call } = context.dependencies;
  if (call === undefined)
    throw new CliArgumentError("Source-control status is unavailable.");
  return Effect.map(call("source-control.status", {}), (result) =>
    writeNodeResult(result, context, {
      toResult: (value) => ({
        command: "source-control.status" as const,
        result: value,
      }),
      toText: ({ result: value }) => statusText(value),
    }),
  );
};
