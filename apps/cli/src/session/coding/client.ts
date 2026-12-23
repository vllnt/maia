import type {
  SessionArchiveResult,
  SessionDiffResult,
  SessionGitStatusParameters,
  SessionGitStatusResult,
  SessionUsageLimitSetResult,
} from "@maiaos/sdk";
import {
  sessionArchiveParametersSchema,
  sessionDiffParametersSchema,
  sessionUsageLimitSetParametersSchema,
} from "@maiaos/sdk";
import * as Effect from "effect/Effect";

import {
  type CliNodeEffect,
  type CliNodeOperations,
  commandIdentifier,
} from "../../local-node/index.js";
import type { SetSessionUsageLimitInput } from "../marks/index.js";

export type DiffSessionInput = {
  readonly sessionId: string;
  readonly stat: boolean;
};

export type ArchiveSessionInput = {
  readonly commandId?: string;
  readonly expectedRevision: string;
  readonly sessionId: string;
  readonly summary?: string;
  readonly transcriptPath?: string;
};

const setUsageLimit = (
  node: CliNodeOperations,
  input: SetSessionUsageLimitInput,
) =>
  Effect.flatMap(commandIdentifier(input.commandId), (commandId) =>
    node.runValidatedNodeOperation(
      { ...input, commandId },
      sessionUsageLimitSetParametersSchema,
      (client, parameters, options) =>
        client.setSessionUsageLimit(parameters, options),
      { commandId },
    ),
  );

/** A coding Session worktree's Git status, as the SDK binds it to the Session named. */
const makeGitStatusClient = (node: CliNodeOperations) => ({
  showSessionGitStatus: (
    parameters: SessionGitStatusParameters,
  ): CliNodeEffect<SessionGitStatusResult> =>
    node.runNodeClientOperation((client, options) =>
      client.showSessionGitStatus(parameters, options),
    ),
});

/** Review, Git status, archive and usage-limit recovery of coding Sessions. */
export const makeCodingSessionClient = (node: CliNodeOperations) => ({
  archiveSession: (
    input: ArchiveSessionInput,
  ): CliNodeEffect<SessionArchiveResult> =>
    Effect.flatMap(commandIdentifier(input.commandId), (commandId) =>
      node.runValidatedNodeOperation(
        {
          ...input,
          commandId,
        },
        sessionArchiveParametersSchema,
        (client, parameters, options) =>
          client.archiveSession(parameters, options),
        { commandId },
      ),
    ),
  diffSession: (input: DiffSessionInput): CliNodeEffect<SessionDiffResult> =>
    node.runValidatedNodeOperation(
      {
        sessionId: input.sessionId,
        ...(input.stat ? { stat: true } : {}),
      },
      sessionDiffParametersSchema,
      (client, parameters, options) => client.diffSession(parameters, options),
    ),
  setSessionUsageLimit: (
    input: SetSessionUsageLimitInput,
  ): CliNodeEffect<SessionUsageLimitSetResult> => setUsageLimit(node, input),
  ...makeGitStatusClient(node),
});
