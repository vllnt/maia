import type { SessionArchiveResult, SessionDiffResult } from "@maiaos/sdk";
import {
  sessionArchiveParametersSchema,
  sessionDiffParametersSchema,
} from "@maiaos/sdk";
import * as Effect from "effect/Effect";

import {
  type CliNodeEffect,
  type CliNodeOperations,
  commandIdentifier,
} from "../local-node/index.js";

export type DiffSessionInput = {
  readonly sessionId: string;
  readonly stat: boolean;
};

export type ArchiveSessionInput = {
  readonly commandId?: string;
  readonly expectedRevision: string;
  readonly sessionId: string;
};

/** Review and archive of coding Sessions, each one Node operation. */
export const makeCodingSessionClient = (node: CliNodeOperations) => ({
  archiveSession: (
    input: ArchiveSessionInput,
  ): CliNodeEffect<SessionArchiveResult> =>
    Effect.flatMap(commandIdentifier(input.commandId), (commandId) =>
      node.runValidatedNodeOperation(
        {
          commandId,
          expectedRevision: input.expectedRevision,
          sessionId: input.sessionId,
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
});
