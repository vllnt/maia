import type { LocalNodeCallResult } from "@maiaos/sdk";
import * as Effect from "effect/Effect";

import {
  cell,
  formatRows,
  type OutputContext,
  withNextPage,
  writeNodeResult,
} from "../../command-line/emit/index.js";
import {
  CliArgumentError,
  parseOptions,
  readPageSize,
  requirePositionals,
} from "../../command-line/input/index.js";
import type { CliNodeCall } from "../../local-node/index.js";

/** What the Workspace Git reads need of the CLI's context, kept structural so this file stays out of the command-tree cycle. */
type CommandContext = OutputContext & {
  readonly dependencies: { readonly call?: CliNodeCall };
};

type Branches = LocalNodeCallResult<"workspace.branches.list">;
type CodeHost = LocalNodeCallResult<"workspace.code-host.show">;
type Branch = Branches["items"][number];

const KINDS = new Set(["all", "local", "remote"] as const);

const readKind = (value: string | undefined) => {
  if (value === undefined) return;
  const kind = [...KINDS].find((candidate) => candidate === value);
  if (kind === undefined)
    throw new CliArgumentError("Option '--kind' must be local, remote or all.");
  return kind;
};

const BRANCH_TABLE = {
  empty: "No branches.",
  headers: ["", "BRANCH", "KIND", "HEAD", "UPSTREAM", "COMMITTED"],
};

const branchRow = (branch: Branch): string =>
  [
    branch.current ? "*" : "",
    cell(branch.name),
    branch.kind,
    branch.headRevision.slice(0, 12),
    cell(branch.upstream ?? "-"),
    branch.committedAt ?? "-",
  ].join("\t");

const readBranchesInput = (tokens: readonly string[]) => {
  const parsed = parseOptions(
    tokens,
    new Set(["--after", "--kind", "--limit", "--query", "--workspace"]),
  );
  requirePositionals(parsed.positionals, 0);
  const workspaceId = parsed.options.get("--workspace");
  if (workspaceId === undefined)
    throw new CliArgumentError("Option '--workspace' is required.");
  const after = parsed.options.get("--after");
  const kind = readKind(parsed.options.get("--kind"));
  const query = parsed.options.get("--query");
  return {
    ...(after === undefined ? {} : { afterCursor: after }),
    ...(kind === undefined ? {} : { kind }),
    limit: readPageSize(parsed.options.get("--limit")),
    ...(query === undefined ? {} : { query }),
    workspaceId,
  };
};

/**
 * `maia workspace branches list --workspace <workspace-id>`: the branches of a
 * Workspace's checkout as they are, local then remote-tracking; Maia never
 * fetches, so remote ones are as fresh as the last fetch.
 */
export const runWorkspaceBranchesList = (
  tokens: readonly string[],
  context: CommandContext,
) => {
  const input = readBranchesInput(tokens);
  const { call } = context.dependencies;
  if (call === undefined)
    return Effect.die(new Error("Missing the typed Node call."));
  return Effect.map(call("workspace.branches.list", input), (result) =>
    writeNodeResult(result, context, {
      toResult: (value: Branches) => ({
        command: "workspace.branches.list" as const,
        result: value,
      }),
      toText: ({ result: value }) =>
        withNextPage(
          formatRows(value.items, branchRow, BRANCH_TABLE),
          value.nextCursor,
        ),
    }),
  );
};

/**
 * `maia workspace code-host show <workspace-id>`: which code host the
 * Workspace's repository uses, from its checkout's remote, without the
 * network; credentials in the remote URL are never shown.
 */
export const runWorkspaceCodeHostShow = (
  tokens: readonly string[],
  context: CommandContext,
) => {
  const parsed = parseOptions(tokens, new Set());
  requirePositionals(parsed.positionals, 1);
  const { call } = context.dependencies;
  if (call === undefined)
    return Effect.die(new Error("Missing the typed Node call."));
  return Effect.map(
    call("workspace.code-host.show", {
      workspaceId: parsed.positionals[0] ?? "",
    }),
    (result) =>
      writeNodeResult(result, context, {
        toResult: (value: CodeHost) => ({
          command: "workspace.code-host.show" as const,
          result: value,
        }),
        toText: ({ result: value }) =>
          `${value.kind}\t${cell(value.host ?? "-")}\t${cell(value.repository ?? "-")}\t${cell(value.remote ?? "-")}\n`,
      }),
  );
};
