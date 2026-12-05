import type { LocalNodeCallResult } from "@maiaos/sdk";
import * as Effect from "effect/Effect";

import {
  type OutputContext,
  writeNodeResult,
} from "../../command-line/emit/index.js";
import {
  parseOptions,
  readExpectedRevision,
  requirePositionals,
} from "../../command-line/input/index.js";
import { type CliNodeCall, commandIdentifier } from "../../local-node/index.js";

/** What this command needs of the CLI's context, kept structural so this file stays out of the command-tree cycle. */
type CommandContext = OutputContext & {
  readonly dependencies: { readonly call?: CliNodeCall };
};

const presenter = {
  toResult: (value: LocalNodeCallResult<"session.unarchive">) => ({
    command: "session.unarchive",
    result: {
      delivery: value.delivery,
      receipt: value.receipt,
      revision: value.session.revision,
      sessionId: value.session.id,
      state: value.session.state,
    },
  }),
  toText: ({
    result,
  }: {
    readonly result: {
      readonly revision: string;
      readonly sessionId: string;
      readonly state: string;
    };
  }) =>
    `${result.sessionId}\trestored\t${result.state}\trevision ${result.revision}\n`,
};

/**
 * `maia session unarchive <session-id> --expected-revision <revision>`:
 * restores an archived Session at its current revision, with a receipt. It
 * comes back stopped; a coding Session gets its worktree back while the Node
 * has not pruned it.
 */
export const runSessionUnarchive = (
  tokens: readonly string[],
  context: CommandContext,
) => {
  const parsed = parseOptions(
    tokens,
    new Set(["--command-id", "--expected-revision"]),
    new Set(),
  );
  requirePositionals(parsed.positionals, 1);
  const expectedRevision = readExpectedRevision(
    parsed.options.get("--expected-revision"),
  );
  const { call } = context.dependencies;
  if (call === undefined)
    return Effect.die(new Error("Missing the typed Node call."));
  return Effect.flatMap(
    commandIdentifier(parsed.options.get("--command-id")),
    (commandId) =>
      Effect.map(
        call("session.unarchive", {
          commandId,
          expectedRevision,
          sessionId: parsed.positionals[0] ?? "",
        }),
        (result) => writeNodeResult(result, context, presenter),
      ),
  );
};
