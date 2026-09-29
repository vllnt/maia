import {
  type AgentPermissionConfirmParameters,
  agentPermissionConfirmParametersSchema,
  type AgentPermissionPreviewParameters,
  agentPermissionPreviewParametersSchema,
} from "@maiaos/sdk";
import { Effect } from "effect";

import {
  CliArgumentError,
  parseOptions,
  requirePositionals,
} from "../command-line/arguments.js";
import type { CommandContext } from "../command-line/context.js";
import { writeNodeResult } from "../command-line/output.js";
import type { CliNodeOperations } from "../local-node/client.js";

export const makeAgentPermissionCliClient = (node: CliNodeOperations) => ({
  confirmAgentPermission: (input: AgentPermissionConfirmParameters) =>
    node.runValidatedNodeOperation(
      input,
      agentPermissionConfirmParametersSchema,
      (client, parameters, options) =>
        client.confirmAgentPermission(parameters, options),
      { commandId: input.commandId },
    ),
  previewAgentPermission: (input: AgentPermissionPreviewParameters) =>
    node.runValidatedNodeOperation(
      input,
      agentPermissionPreviewParametersSchema,
      (client, parameters, options) =>
        client.previewAgentPermission(parameters, options),
    ),
});

const AGENT_PERMISSION_USAGE =
  "maia session agent-permission <preview|confirm> --input-stdin";

type AgentPermissionStdin = NonNullable<CommandContext["io"]["stdin"]>;

type AgentPermissionInvocation = {
  readonly action: "confirm" | "preview";
  readonly stdin: AgentPermissionStdin;
};

const requireAgentPermissionInvocation = (
  tokens: readonly string[],
  context: CommandContext,
): AgentPermissionInvocation => {
  const [action, ...rest] = tokens;
  if (action !== "preview" && action !== "confirm")
    throw new CliArgumentError(`Usage: ${AGENT_PERMISSION_USAGE}`);
  const parsed = parseOptions(rest, new Set(), new Set(["--input-stdin"]));
  requirePositionals(parsed.positionals, 0, AGENT_PERMISSION_USAGE);
  if (!parsed.flags.has("--input-stdin") || context.io.stdin === undefined)
    throw new CliArgumentError("Bounded JSON '--input-stdin' is required.");
  return { action, stdin: context.io.stdin };
};

const readAgentPermissionInput = (stdin: AgentPermissionStdin) =>
  Effect.gen(function* () {
    const text = yield* Effect.promise(() =>
      stdin({
        label: "Agent permission input",
        maxBytes: 8192,
        maxChunks: 32,
      }),
    );
    return yield* Effect.try({
      catch: () =>
        new CliArgumentError(
          "Agent permission input must be a strict JSON operation input.",
        ),
      try: () => JSON.parse(text) as unknown,
    });
  });

const previewAgentPermission = (input: unknown, context: CommandContext) =>
  Effect.gen(function* () {
    const parameters = agentPermissionPreviewParametersSchema.safeParse(input);
    const operation = context.dependencies.previewAgentPermission;
    if (!parameters.success || operation === undefined)
      throw new CliArgumentError("Invalid Agent permission preview input.");
    const result = yield* Effect.promise(() => operation(parameters.data));
    return yield* Effect.sync(() =>
      writeNodeResult(result, context, (value) => ({
        command: "session.agent-permission.preview",
        result: value,
      })),
    );
  });

const confirmAgentPermission = (input: unknown, context: CommandContext) =>
  Effect.gen(function* () {
    const parameters = agentPermissionConfirmParametersSchema.safeParse(input);
    const operation = context.dependencies.confirmAgentPermission;
    if (!parameters.success || operation === undefined)
      throw new CliArgumentError(
        "Invalid Agent permission confirmation input.",
      );
    const result = yield* Effect.promise(() => operation(parameters.data));
    return yield* Effect.sync(() =>
      writeNodeResult(result, context, (value) => ({
        command: "session.agent-permission.confirm",
        result: value,
      })),
    );
  });

export const runAgentPermissionCommand = (
  tokens: readonly string[],
  context: CommandContext,
): Promise<number> => {
  const { action, stdin } = requireAgentPermissionInvocation(tokens, context);
  return Effect.runPromise(
    Effect.gen(function* () {
      const input = yield* readAgentPermissionInput(stdin);
      return yield* action === "preview"
        ? previewAgentPermission(input, context)
        : confirmAgentPermission(input, context);
    }),
  );
};
