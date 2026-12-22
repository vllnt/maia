import type {
  SessionGitStatusParameters,
  SessionGitStatusResult,
} from "@maiaos/sdk";
import * as Effect from "effect/Effect";

import {
  type OutputContext,
  writeNodeResult,
} from "../../command-line/emit/index.js";
import {
  parseOptions,
  requirePositionals,
} from "../../command-line/input/index.js";
import type { CliNodeEffect } from "../../local-node/index.js";

type Status = SessionGitStatusResult;

/** What `session git status` needs of the CLI's context, kept structural so this file stays out of the command-tree cycle. */
type CommandContext = OutputContext & {
  readonly dependencies: {
    readonly showSessionGitStatus?: (
      parameters: SessionGitStatusParameters,
    ) => CliNodeEffect<Status>;
  };
};

const counts = (value: {
  readonly ahead?: number;
  readonly behind?: number;
}): string =>
  value.ahead === undefined || value.behind === undefined
    ? "unknown"
    : `ahead ${String(value.ahead)} behind ${String(value.behind)}`;

const statusText = ({ result }: { readonly result: Status }): string =>
  [
    `branch\t${result.branch ?? "(detached)"}`,
    `head\t${result.headRevision}`,
    `base\t${result.baseRef} ${result.baseRevision ?? "(no longer a commit)"}\t${counts(result)}`,
    `upstream\t${result.upstream === undefined ? "none" : `${result.upstream.name}\t${counts(result.upstream)}`}`,
    `changed\t${String(result.changedFiles)}${result.dirty ? " (dirty)" : " (clean)"}`,
    `observed\t${result.observedAt}`,
    "",
  ].join("\n");

/**
 * `maia session git status <session-id>`: a coding Session's branch, head,
 * uncommitted files and commits ahead and behind its base and upstream,
 * read from its worktree without a fetch.
 */
export const runSessionGitStatus = (
  tokens: readonly string[],
  context: CommandContext,
) => {
  const parsed = parseOptions(tokens, new Set());
  requirePositionals(parsed.positionals, 1);
  const { showSessionGitStatus } = context.dependencies;
  if (showSessionGitStatus === undefined)
    return Effect.die(new Error("Missing the Session Git status operation."));
  return Effect.map(
    showSessionGitStatus({ sessionId: parsed.positionals[0] ?? "" }),
    (result) =>
      writeNodeResult(result, context, {
        toResult: (value: Status) => ({
          command: "session.git.status" as const,
          result: value,
        }),
        toText: statusText,
      }),
  );
};
