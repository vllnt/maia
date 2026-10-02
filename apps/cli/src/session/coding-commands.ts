import type { SessionArchiveResult } from "@maiaos/sdk";
import { Effect } from "effect";

import {
  CliArgumentError,
  type CommandContext,
  type CommandEffect,
  parseOptions,
  readExpectedRevision,
  requirePositionals,
  writeNodeResult,
} from "../command-line/index.js";

const DIFF_USAGE = "maia session diff <session-id> [--stat]";
const ARCHIVE_USAGE =
  "maia session archive <session-id> --expected-revision <revision>";

const requireSessionId = (positionals: readonly string[]): string => {
  const sessionId = positionals[0];
  if (sessionId === undefined)
    throw new CliArgumentError("The session identifier is missing.");
  return sessionId;
};

/** What a coding Session changed against its base; `--stat` omits the patch. */
export const runSessionDiff = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const parsed = parseOptions(tokens, new Set(), new Set(["--stat"]));
    requirePositionals(parsed.positionals, 1, DIFF_USAGE);
    const { diffSession } = context.dependencies;
    if (diffSession === undefined)
      throw new CliArgumentError("Session diff is unavailable.");
    const result = yield* diffSession({
      sessionId: requireSessionId(parsed.positionals),
      stat: parsed.flags.has("--stat"),
    });
    return writeNodeResult(result, context, (value) => ({
      command: "session.diff",
      result: value,
    }));
  });

const summarizeArchive = (result: SessionArchiveResult) => ({
  archive: result.archive,
  delivery: result.delivery,
  receipt: result.receipt,
  revision: result.session.revision,
  sessionId: result.session.id,
  state: result.session.state,
});

/**
 * Stops a coding Session, keeps its work on its branch and schedules the
 * proven removal of its worktree.
 */
export const runSessionArchive = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const parsed = parseOptions(
      tokens,
      new Set(["--command-id", "--expected-revision"]),
    );
    requirePositionals(parsed.positionals, 1, ARCHIVE_USAGE);
    const { archiveSession } = context.dependencies;
    if (archiveSession === undefined)
      throw new CliArgumentError("Session archive is unavailable.");
    const commandId = parsed.options.get("--command-id");
    const result = yield* archiveSession({
      ...(commandId === undefined ? {} : { commandId }),
      expectedRevision: readExpectedRevision(
        parsed.options.get("--expected-revision"),
      ),
      sessionId: requireSessionId(parsed.positionals),
    });
    return writeNodeResult(result, context, (value) => ({
      command: "session.archive",
      result: summarizeArchive(value),
    }));
  });
