import type { SessionArchiveResult } from "@maiaos/sdk";
import { Effect } from "effect";

import {
  CliArgumentError,
  type CommandContext,
  type CommandEffect,
  parseOptions,
  readExpectedRevision,
  requirePositionals,
} from "../command-line/index.js";

import type { ArchiveSessionInput } from "./coding-client.js";
import { writeSessionResult } from "./output/index.js";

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
    requirePositionals(parsed.positionals, 1);
    const { diffSession } = context.dependencies;
    if (diffSession === undefined)
      throw new CliArgumentError("Session diff is unavailable.");
    const result = yield* diffSession({
      sessionId: requireSessionId(parsed.positionals),
      stat: parsed.flags.has("--stat"),
    });
    return writeSessionResult(result, context, (value) => ({
      command: "session.diff",
      result: value,
    }));
  });

const summarizeArchive = (result: SessionArchiveResult) => ({
  ...(result.archive === undefined ? {} : { archive: result.archive }),
  delivery: result.delivery,
  receipt: result.receipt,
  revision: result.session.revision,
  sessionId: result.session.id,
  state: result.session.state,
  ...(result.summary === undefined ? {} : { summary: result.summary }),
  ...(result.transcriptPath === undefined
    ? {}
    : { transcriptPath: result.transcriptPath }),
});

const readArchiveInput = (tokens: readonly string[]): ArchiveSessionInput => {
  const parsed = parseOptions(
    tokens,
    new Set([
      "--command-id",
      "--expected-revision",
      "--summary",
      "--transcript",
    ]),
  );
  requirePositionals(parsed.positionals, 1);
  const commandId = parsed.options.get("--command-id");
  const summary = parsed.options.get("--summary");
  const transcriptPath = parsed.options.get("--transcript");
  return {
    ...(commandId === undefined ? {} : { commandId }),
    expectedRevision: readExpectedRevision(
      parsed.options.get("--expected-revision"),
    ),
    sessionId: requireSessionId(parsed.positionals),
    ...(summary === undefined ? {} : { summary }),
    ...(transcriptPath === undefined ? {} : { transcriptPath }),
  };
};

/**
 * Stops a coding Session, keeps its work on its branch and schedules the
 * proven removal of its worktree. A Session without a worktree stops and ends its runtime.
 * `--summary` and `--transcript` are the caller's note, kept in the receipt.
 */
export const runSessionArchive = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const input = readArchiveInput(tokens);
    const { archiveSession } = context.dependencies;
    if (archiveSession === undefined)
      throw new CliArgumentError("Session archive is unavailable.");
    const result = yield* archiveSession(input);
    return writeSessionResult(result, context, (value) => ({
      command: "session.archive",
      result: summarizeArchive(value),
    }));
  });
