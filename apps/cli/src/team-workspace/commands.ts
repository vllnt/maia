import {
  TEAM_WORKSPACE_BOOTSTRAP_SCHEMA_VERSION,
  type TeamWorkspaceBootstrapPreviewParameters,
  teamWorkspaceBootstrapPreviewParametersSchema,
} from "@maiaos/sdk";
import * as Effect from "effect/Effect";
import * as Ref from "effect/Ref";

import {
  CliArgumentError,
  type CommandContext,
  type CommandEffect,
  parseOptions,
  reportError,
  requirePositionals,
} from "../command-line/index.js";
import { commandIdentifier } from "../local-node/index.js";

import {
  type BootstrapDependencies,
  type Ceremony,
  nodeUnavailable,
  recoveryFor,
  runCeremony,
} from "./ceremony.js";
import type { BootstrapNode } from "./launcher.js";

const OPTIONS = new Set(["--command-id", "--owner-name", "--workspace-name"]);

type BootstrapRequest = {
  readonly commandId?: string;
  readonly ownerDisplayName: string;
  readonly profile: string;
  readonly workspaceName: string;
};

const requiredOption = (
  options: ReadonlyMap<string, string>,
  name: string,
): string => {
  const value = options.get(name);
  if (value === undefined)
    throw new CliArgumentError(`Option '${name}' is required.`);
  return value;
};

const requiredProfile = (context: CommandContext): string => {
  if (context.profile === undefined)
    throw new CliArgumentError(
      "Option '--profile' is required: it names the profile whose Node this command starts.",
    );
  return context.profile;
};

const requireTerminalSession = (context: CommandContext): void => {
  if (context.io.interactive !== true)
    throw new CliArgumentError(
      "A person must confirm at a terminal: run this with standard input and error attached to a terminal and without '--no-input'.",
    );
};

const readRequest = (
  tokens: readonly string[],
  context: CommandContext,
): BootstrapRequest => {
  const parsed = parseOptions(tokens, OPTIONS);
  requirePositionals(parsed.positionals, 0);
  const profile = requiredProfile(context);
  requireTerminalSession(context);
  const commandId = parsed.options.get("--command-id");
  return {
    ...(commandId === undefined ? {} : { commandId }),
    ownerDisplayName: requiredOption(parsed.options, "--owner-name"),
    profile,
    workspaceName: requiredOption(parsed.options, "--workspace-name"),
  };
};

const requireDependencies = (
  context: CommandContext,
): BootstrapDependencies => {
  const {
    applyBootstrap,
    confirmOnTerminal,
    getReceipt,
    previewBootstrap,
    startBootstrapNode,
  } = context.dependencies;
  if (
    applyBootstrap === undefined ||
    confirmOnTerminal === undefined ||
    previewBootstrap === undefined ||
    startBootstrapNode === undefined
  )
    throw new CliArgumentError("This CLI cannot bootstrap a Node.");
  return {
    applyBootstrap,
    confirmOnTerminal,
    getReceipt,
    previewBootstrap,
    startBootstrapNode,
  };
};

const previewParametersFor = (request: BootstrapRequest) =>
  Effect.gen(function* () {
    const parsed = teamWorkspaceBootstrapPreviewParametersSchema.safeParse({
      commandId: yield* commandIdentifier(request.commandId),
      expectedBootstrapRevision: "0",
      ownerDisplayName: request.ownerDisplayName,
      schemaVersion: TEAM_WORKSPACE_BOOTSTRAP_SCHEMA_VERSION,
      workspaceName: request.workspaceName,
    });
    return parsed.success
      ? parsed.data
      : yield* new CliArgumentError(
          "The bootstrap input is invalid: a name is 1 to 160 UTF-8 bytes of NFC text without control characters or edge whitespace, and '--command-id' is a protocol identifier.",
        );
  });

const reportExit = (
  node: BootstrapNode,
  ceremony: Pick<Ceremony, "context" | "parameters" | "profile" | "sent">,
) =>
  node.exited.pipe(
    Effect.catch((error) =>
      Effect.map(Ref.get(ceremony.sent), (confirmed) =>
        reportError(nodeUnavailable(error.message), {
          ...ceremony.context,
          ...(confirmed ? { recovery: recoveryFor(ceremony) } : {}),
        }),
      ),
    ),
  );

type Plan = Omit<Ceremony, "node" | "sent">;

const supervise = (plan: Plan) =>
  plan.dependencies.startBootstrapNode(plan.profile).pipe(
    Effect.matchEffect({
      onFailure: (error) =>
        Effect.succeed(
          reportError(nodeUnavailable(error.message), plan.context),
        ),
      onSuccess: (node) =>
        Effect.flatMap(Ref.make(false), (sent) => {
          const ceremony: Ceremony = { ...plan, node, sent };
          return Effect.raceFirst(
            runCeremony(ceremony),
            reportExit(node, ceremony),
          );
        }),
    }),
  );

const plan = (
  request: BootstrapRequest,
  context: CommandContext,
  parameters: TeamWorkspaceBootstrapPreviewParameters,
): Plan => ({
  context,
  dependencies: requireDependencies(context),
  parameters,
  profile: request.profile,
});

export const runNodeBootstrap = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const request = readRequest(tokens, context);
    const parameters = yield* previewParametersFor(request);
    return yield* Effect.scoped(supervise(plan(request, context, parameters)));
  });
