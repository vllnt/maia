import type { SessionPinResult } from "@maiaos/sdk";
import * as Effect from "effect/Effect";

import {
  type OutputContext,
  writeNodeResult,
} from "../../../command-line/emit/index.js";
import {
  parseOptions,
  readExpectedRevision,
  requirePositionals,
} from "../../../command-line/input/index.js";
import { commandIdentifier } from "../../../local-node/index.js";

import type { SessionMarks } from "./client.js";

/** What this command needs of the CLI's context, kept structural so this file stays out of the command-tree cycle. */
type CommandContext = OutputContext & {
  readonly dependencies: Partial<Pick<SessionMarks, "pinSession">>;
};

const readPin = (tokens: readonly string[]) => {
  const parsed = parseOptions(
    tokens,
    new Set(["--command-id", "--expected-revision"]),
    new Set(["--off"]),
  );
  requirePositionals(parsed.positionals, 1);
  return {
    commandId: parsed.options.get("--command-id"),
    expectedRevision: readExpectedRevision(
      parsed.options.get("--expected-revision"),
    ),
    pinned: !parsed.flags.has("--off"),
    sessionId: parsed.positionals[0] ?? "",
  };
};

const presenter = {
  toResult: (value: SessionPinResult) => ({
    command: "session.pin",
    result: {
      delivery: value.delivery,
      pinned: value.session.pinnedAt !== undefined,
      receipt: value.receipt,
      revision: value.session.revision,
      sessionId: value.session.id,
    },
  }),
  toText: ({
    result,
  }: {
    readonly result: {
      readonly pinned: boolean;
      readonly revision: string;
      readonly sessionId: string;
    };
  }) =>
    `${result.sessionId}\t${result.pinned ? "pinned" : "unpinned"}\trevision ${result.revision}\n`,
};

/**
 * `maia session pin <session-id> --expected-revision <revision> [--off]`:
 * pins the Session at its current revision, or unpins it with `--off`, with
 * a receipt.
 */
export const runSessionPin = (
  tokens: readonly string[],
  context: CommandContext,
) => {
  const { commandId, ...pin } = readPin(tokens);
  const { pinSession } = context.dependencies;
  if (pinSession === undefined)
    return Effect.die(new Error("Missing the Session pin operation."));
  return Effect.flatMap(commandIdentifier(commandId), (exactCommandId) =>
    Effect.map(pinSession({ ...pin, commandId: exactCommandId }), (result) =>
      writeNodeResult(result, context, presenter),
    ),
  );
};
