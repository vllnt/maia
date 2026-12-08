import {
  type LocalNodeRequestOptions,
  projectPageArchiveParametersSchema,
  projectPageCreateParametersSchema,
  type ProjectPageHistoryParameters,
  projectPageHistoryParametersSchema,
  type ProjectPageListParameters,
  projectPageListParametersSchema,
  projectPageMoveParametersSchema,
  projectPagePatchParametersSchema,
  projectPageRestoreParametersSchema,
  type ProjectPageShowParameters,
  projectPageShowParametersSchema,
} from "@maiaos/sdk";
import type { LocalNodeEffectClient } from "@maiaos/sdk/node/effect";
import type * as Effect from "effect/Effect";

import type {
  CliNodeOperations,
  ParameterSchema,
} from "../local-node/index.js";

/** A write's parameters as the file gave them, with the Project and command ID the CLI adds; the SDK schema checks the rest. */
export type ProjectPageWriteInput = Readonly<Record<string, unknown>> & {
  readonly commandId: string;
  readonly projectId: string;
};

/** A Project's pages: the list, one page at its current revision, and its history. */
const makeProjectPageReads = (node: CliNodeOperations) => ({
  listProjectPageHistory: (input: ProjectPageHistoryParameters) =>
    node.runValidatedNodeOperation(
      input,
      projectPageHistoryParametersSchema,
      (client, parameters, options) =>
        client.listProjectPageHistory(parameters, options),
    ),
  listProjectPages: (input: ProjectPageListParameters) =>
    node.runValidatedNodeOperation(
      input,
      projectPageListParametersSchema,
      (client, parameters, options) =>
        client.listProjectPages(parameters, options),
    ),
  showProjectPage: (input: ProjectPageShowParameters) =>
    node.runValidatedNodeOperation(
      input,
      projectPageShowParametersSchema,
      (client, parameters, options) =>
        client.showProjectPage(parameters, options),
    ),
});

/** The SDK operation a page change calls, picked from the client. */
type PickWrite<TParameters, TValue> = (
  client: LocalNodeEffectClient,
) => (
  parameters: TParameters,
  options: LocalNodeRequestOptions,
) => Effect.Effect<TValue, unknown>;

/**
 * A page change. It carries its command ID, so an unknown outcome names the
 * command to send again.
 */
const write =
  <TParameters, TValue>(
    node: CliNodeOperations,
    schema: ParameterSchema<TParameters>,
    pick: PickWrite<TParameters, TValue>,
  ) =>
  (input: ProjectPageWriteInput) =>
    node.runValidatedNodeOperation(
      input,
      schema,
      (client, parameters, options) => pick(client)(parameters, options),
      { commandId: input.commandId },
    );

export const makeProjectPageClient = (node: CliNodeOperations) => ({
  ...makeProjectPageReads(node),
  archiveProjectPage: write(
    node,
    projectPageArchiveParametersSchema,
    (client) => client.archiveProjectPage,
  ),
  createProjectPage: write(
    node,
    projectPageCreateParametersSchema,
    (client) => client.createProjectPage,
  ),
  moveProjectPage: write(
    node,
    projectPageMoveParametersSchema,
    (client) => client.moveProjectPage,
  ),
  patchProjectPage: write(
    node,
    projectPagePatchParametersSchema,
    (client) => client.patchProjectPage,
  ),
  restoreProjectPage: write(
    node,
    projectPageRestoreParametersSchema,
    (client) => client.restoreProjectPage,
  ),
});

export type ProjectPageCliDependencies = ReturnType<
  typeof makeProjectPageClient
>;
