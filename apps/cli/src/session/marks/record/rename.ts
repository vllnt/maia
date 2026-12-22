import type { SessionRenameResult } from "@maiaos/sdk";
import * as Effect from "effect/Effect";

import {
  cell,
  type OutputContext,
  writeNodeResult,
} from "../../../command-line/emit/index.js";
import {
  CliArgumentError,
  parseOptions,
  readExpectedRevision,
  requirePositionals,
} from "../../../command-line/input/index.js";
import { commandIdentifier } from "../../../local-node/index.js";

import type { SessionMarks } from "./client.js";

/** What this command needs of the CLI's context, kept structural so this file stays out of the command-tree cycle. */
type CommandContext = OutputContext & {
  readonly dependencies: Partial<Pick<SessionMarks, "renameSession">>;
};

const readRename = (tokens: readonly string[]) => {
  const parsed = parseOptions(
    tokens,
    new Set(["--command-id", "--expected-revision", "--title"]),
  );
  requirePositionals(parsed.positionals, 1);
  const title = parsed.options.get("--title");
  if (title === undefined)
    throw new CliArgumentError("Option '--title' is required.");
  return {
    commandId: parsed.options.get("--command-id"),
    expectedRevision: readExpectedRevision(
      parsed.options.get("--expected-revision"),
    ),
    sessionId: parsed.positionals[0] ?? "",
    title,
  };
};

const presenter = {
  toResult: (value: SessionRenameResult) => ({
    command: "session.rename",
    result: {
      delivery: value.delivery,
      receipt: value.receipt,
      revision: value.session.revision,
      sessionId: value.session.id,
      title: value.session.title ?? "",
    },
  }),
  toText: ({
    result,
  }: {
    readonly result: {
      readonly revision: string;
      readonly sessionId: string;
      readonly title: string;
    };
  }) =>
    `${result.sessionId}\t${cell(result.title)}\trevision ${result.revision}\n`,
};

/**
 * `maia session rename <session-id> --title <text> --expected-revision
 * <revision>`: a new title at the Session's current revision, with a receipt.
 */
export const runSessionRename = (
  tokens: readonly string[],
  context: CommandContext,
) => {
  const { commandId, ...rename } = readRename(tokens);
  const { renameSession } = context.dependencies;
  if (renameSession === undefined)
    return Effect.die(new Error("Missing the Session rename operation."));
  return Effect.flatMap(commandIdentifier(commandId), (exactCommandId) =>
    Effect.map(
      renameSession({ ...rename, commandId: exactCommandId }),
      (result) => writeNodeResult(result, context, presenter),
    ),
  );
};
