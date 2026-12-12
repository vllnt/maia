import type { LocalNodeClient } from "@maiaos/sdk";
import * as Effect from "effect/Effect";

import {
  cell,
  formatRows,
  type OutputContext,
  withNextPage,
  writeNodeResult,
} from "../command-line/emit/index.js";
import {
  CliArgumentError,
  parseOptions,
  readPageSize,
  requirePositionals,
} from "../command-line/input/index.js";

import type { ProjectLookupCliDependencies } from "./lookup-client.js";

/** What the code host reads need of the CLI's context, kept structural so this file stays out of the command-tree cycle. */
type CommandContext = OutputContext & {
  readonly dependencies: Partial<
    Pick<
      ProjectLookupCliDependencies,
      | "listWorkspaceCodeHostIssues"
      | "listWorkspaceCodeHostPullRequests"
      | "showWorkspaceCodeHostAccess"
    >
  >;
};

type ResultOf<TName extends keyof LocalNodeClient> = Awaited<
  ReturnType<LocalNodeClient[TName]>
>;
type Access = ResultOf<"showWorkspaceCodeHostAccess">;
type PullRequests = ResultOf<"listWorkspaceCodeHostPullRequests">;
type Issues = ResultOf<"listWorkspaceCodeHostIssues">;
type Fresh = Pick<Access, "access" | "observedAt" | "refreshError">;

/** The access line: connected with the permission, or the state, why, and the command that fixes it. */
const accessText = ({ access, observedAt, refreshError }: Fresh): string => {
  const read = `read ${observedAt}${refreshError === undefined ? "" : `, last refresh ${refreshError}`}`;
  if (access.state === "connected")
    return `connected\t${cell(access.repository)}\t${access.permission}\tas ${access.viewer}\t${read}\n`;
  const fix =
    "command" in access && access.command !== undefined
      ? `\nRun: ${access.command}`
      : "";
  return `${access.state}\t${cell(access.reason)}${fix}\n`;
};

const readBoolean = (name: string, value: string | undefined) => {
  if (value === undefined) return;
  if (value === "true" || value === "false") return value === "true";
  throw new CliArgumentError(`Option '${name}' must be true or false.`);
};

const readState = (value: string | undefined): "closed" | "open" => {
  if (value === undefined || value === "open") return "open";
  if (value === "closed") return "closed";
  throw new CliArgumentError("Option '--state' must be open or closed.");
};

/** The shared list options; `--draft` exists for pull requests alone. */
const readListInput = (tokens: readonly string[], draft: boolean) => {
  const parsed = parseOptions(
    tokens,
    new Set([
      "--after",
      "--limit",
      "--state",
      "--workspace",
      ...(draft ? ["--draft"] : []),
    ]),
    new Set(["--mine", "--refresh"]),
  );
  requirePositionals(parsed.positionals, 0);
  const workspaceId = parsed.options.get("--workspace");
  if (workspaceId === undefined)
    throw new CliArgumentError("Option '--workspace' is required.");
  const after = parsed.options.get("--after");
  const drafts = readBoolean("--draft", parsed.options.get("--draft"));
  return {
    ...(after === undefined ? {} : { afterCursor: after }),
    ...(drafts === undefined ? {} : { draft: drafts }),
    limit: readPageSize(parsed.options.get("--limit"), MAX_PAGE),
    ...(parsed.flags.has("--mine") ? { mine: true } : {}),
    ...(parsed.flags.has("--refresh") ? { refresh: true } : {}),
    state: readState(parsed.options.get("--state")),
    workspaceId,
  };
};

/** The most items one page holds, the protocol's bound; the Node refuses a larger page. */
const MAX_PAGE = 50;

const missingRead = () =>
  Effect.die(new Error("Missing the Node's code host read."));

/**
 * `maia workspace code-host access show <workspace-id>`: whether Maia may
 * read the Workspace's repository through the host's `gh`, with the
 * permission it has, or the state that refuses it and the fix.
 */
export const runWorkspaceCodeHostAccessShow = (
  tokens: readonly string[],
  context: CommandContext,
) => {
  const parsed = parseOptions(tokens, new Set(), new Set(["--refresh"]));
  requirePositionals(parsed.positionals, 1);
  const { showWorkspaceCodeHostAccess } = context.dependencies;
  if (showWorkspaceCodeHostAccess === undefined) return missingRead();
  return Effect.map(
    showWorkspaceCodeHostAccess({
      ...(parsed.flags.has("--refresh") ? { refresh: true } : {}),
      workspaceId: parsed.positionals[0] ?? "",
    }),
    (result) =>
      writeNodeResult(result, context, {
        toResult: (value: Access) => ({
          command: "workspace.code-host.access.show" as const,
          result: value,
        }),
        toText: ({ result: value }) => accessText(value),
      }),
  );
};

const PULL_TABLE = {
  empty: "No pull requests.",
  headers: [
    "#",
    "STATE",
    "CHECKS",
    "REVIEW",
    "MERGE",
    "AUTHOR",
    "UPDATED",
    "SESSION",
    "TITLE",
  ],
};
const ISSUE_TABLE = {
  empty: "No issues.",
  headers: [
    "#",
    "STATE",
    "COMMENTS",
    "AUTHOR",
    "ASSIGNEES",
    "LABELS",
    "UPDATED",
    "TITLE",
  ],
};

const pullRow = (pull: PullRequests["items"][number]): string =>
  [
    String(pull.number),
    pull.draft ? `${pull.state} draft` : pull.state,
    pull.checks ?? "-",
    pull.review ?? "-",
    pull.mergeable ?? "-",
    cell(pull.author ?? "-"),
    pull.updatedAt,
    pull.sessionId ?? "-",
    cell(pull.title),
  ].join("\t");

const issueRow = (issue: Issues["items"][number]): string =>
  [
    String(issue.number),
    issue.state,
    String(issue.comments),
    cell(issue.author ?? "-"),
    cell(issue.assignees.join(",") || "-"),
    cell(issue.labels.join(",") || "-"),
    issue.updatedAt,
    cell(issue.title),
  ].join("\t");

/** A list's text: the rows when the repository is readable, else the access line that says why not. */
const listText = <TItem>(
  value: Fresh & {
    readonly items: readonly TItem[];
    readonly nextCursor?: string | undefined;
  },
  row: (item: TItem) => string,
  table: { readonly empty: string; readonly headers: readonly string[] },
) =>
  value.access.state === "connected"
    ? withNextPage(formatRows(value.items, row, table), value.nextCursor)
    : accessText(value);

/**
 * `maia workspace code-host pull-requests list --workspace <workspace-id>`:
 * one page of the repository's pull requests, the last updated first, from
 * the Node's cache unless `--refresh` asks it to read GitHub now.
 */
export const runWorkspaceCodeHostPullRequestsList = (
  tokens: readonly string[],
  context: CommandContext,
) => {
  const input = readListInput(tokens, true);
  const { listWorkspaceCodeHostPullRequests } = context.dependencies;
  if (listWorkspaceCodeHostPullRequests === undefined) return missingRead();
  return Effect.map(listWorkspaceCodeHostPullRequests(input), (result) =>
    writeNodeResult(result, context, {
      toResult: (value: PullRequests) => ({
        command: "workspace.code-host.pull-requests.list" as const,
        result: value,
      }),
      toText: ({ result: value }) => listText(value, pullRow, PULL_TABLE),
    }),
  );
};

/**
 * `maia workspace code-host issues list --workspace <workspace-id>`: one page
 * of the repository's issues, the last updated first.
 */
export const runWorkspaceCodeHostIssuesList = (
  tokens: readonly string[],
  context: CommandContext,
) => {
  const input = readListInput(tokens, false);
  const { listWorkspaceCodeHostIssues } = context.dependencies;
  if (listWorkspaceCodeHostIssues === undefined) return missingRead();
  return Effect.map(listWorkspaceCodeHostIssues(input), (result) =>
    writeNodeResult(result, context, {
      toResult: (value: Issues) => ({
        command: "workspace.code-host.issues.list" as const,
        result: value,
      }),
      toText: ({ result: value }) => listText(value, issueRow, ISSUE_TABLE),
    }),
  );
};
