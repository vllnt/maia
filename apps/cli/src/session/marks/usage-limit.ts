import type {
  SessionUsageLimitSetParameters,
  SessionUsageLimitSetResult,
} from "@maiaos/sdk";
import * as Effect from "effect/Effect";

import {
  type OutputContext,
  writeNodeResult,
} from "../../command-line/emit/index.js";
import {
  CliArgumentError,
  parseOptions,
  readExpectedRevision,
  requirePositionals,
} from "../../command-line/input/index.js";
import type { CliNodeEffect } from "../../local-node/index.js";

export type SetSessionUsageLimitInput = Omit<
  SessionUsageLimitSetParameters,
  "commandId"
> & {
  readonly commandId?: string;
};

type UsageLimitContext = OutputContext & {
  readonly dependencies: {
    readonly setSessionUsageLimit?: (
      input: SetSessionUsageLimitInput,
    ) => CliNodeEffect<SessionUsageLimitSetResult>;
  };
};

const presenter = {
  toResult: (result: SessionUsageLimitSetResult) => ({
    command: "session.usage-limit.set",
    result,
  }),
  toText: ({ result }: { readonly result: SessionUsageLimitSetResult }) =>
    `${result.session.id}\trevision ${result.session.revision}\tusage limit recovery updated\n`,
};

const parseUsageLimit = (tokens: readonly string[]) => {
  const { options, positionals } = parseOptions(
    tokens,
    new Set(["--command-id", "--expected-revision"]),
    new Set(),
  );
  requirePositionals(positionals, 2);
  const [sessionId = "", action] = positionals;
  if (action !== "at-reset" && action !== "resume-now" && action !== "snooze")
    throw new CliArgumentError("Choose at-reset, resume-now or snooze.");
  const expectedRevision = readExpectedRevision(
    options.get("--expected-revision"),
  );
  const commandId = options.get("--command-id");
  return {
    action,
    ...(commandId === undefined ? {} : { commandId }),
    expectedRevision,
    sessionId,
  } as const;
};

export const runSessionUsageLimit = (
  tokens: readonly string[],
  context: UsageLimitContext,
) => {
  const input = parseUsageLimit(tokens);
  const { setSessionUsageLimit } = context.dependencies;
  if (setSessionUsageLimit === undefined)
    return Effect.die(new Error("Missing the Session usage-limit operation."));
  return Effect.map(setSessionUsageLimit(input), (result) =>
    writeNodeResult(result, context, presenter),
  );
};
