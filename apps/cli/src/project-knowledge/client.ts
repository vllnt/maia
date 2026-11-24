import {
  type ProjectKnowledgeAddChunkParameters,
  projectKnowledgeAddChunkParametersSchema,
  type ProjectKnowledgeAddCommitParameters,
  projectKnowledgeAddCommitParametersSchema,
  type ProjectKnowledgeAddConfirmParameters,
  projectKnowledgeAddConfirmParametersSchema,
  type ProjectKnowledgeAddPreviewParameters,
  projectKnowledgeAddPreviewParametersSchema,
  type ProjectKnowledgeListParameters,
  projectKnowledgeListParametersSchema,
  type ProjectKnowledgeRemoveConfirmParameters,
  projectKnowledgeRemoveConfirmParametersSchema,
  type ProjectKnowledgeRemovePreviewParameters,
  projectKnowledgeRemovePreviewParametersSchema,
} from "@maiaos/sdk";

import type { CliNodeOperations } from "../local-node/index.js";

/** The read and the two previews: each is one request and changes nothing. */
const readsAndPreviews = (node: CliNodeOperations) => ({
  listProjectKnowledge: (input: ProjectKnowledgeListParameters) =>
    node.runValidatedNodeOperation(
      input,
      projectKnowledgeListParametersSchema,
      (client, parameters, options) =>
        client.listProjectKnowledge(parameters, options),
    ),
  previewProjectKnowledgeAdd: (input: ProjectKnowledgeAddPreviewParameters) =>
    node.runValidatedNodeOperation(
      input,
      projectKnowledgeAddPreviewParametersSchema,
      (client, parameters, options) =>
        client.previewProjectKnowledgeAdd(parameters, options),
    ),
  previewProjectKnowledgeRemove: (
    input: ProjectKnowledgeRemovePreviewParameters,
  ) =>
    node.runValidatedNodeOperation(
      input,
      projectKnowledgeRemovePreviewParametersSchema,
      (client, parameters, options) =>
        client.previewProjectKnowledgeRemove(parameters, options),
    ),
});

/** The steps of an add after its preview. The commit writes the receipt, so the commit names its command ID for an unknown outcome to reconcile. */
const uploadSteps = (node: CliNodeOperations) => ({
  commitProjectKnowledgeAdd: (input: ProjectKnowledgeAddCommitParameters) =>
    node.runValidatedNodeOperation(
      input,
      projectKnowledgeAddCommitParametersSchema,
      (client, parameters, options) =>
        client.commitProjectKnowledgeAdd(parameters, options),
      { commandId: input.commandId },
    ),
  confirmProjectKnowledgeAdd: (input: ProjectKnowledgeAddConfirmParameters) =>
    node.runValidatedNodeOperation(
      input,
      projectKnowledgeAddConfirmParametersSchema,
      (client, parameters, options) =>
        client.confirmProjectKnowledgeAdd(parameters, options),
    ),
  sendProjectKnowledgeChunk: (input: ProjectKnowledgeAddChunkParameters) =>
    node.runValidatedNodeOperation(
      input,
      projectKnowledgeAddChunkParametersSchema,
      (client, parameters, options) =>
        client.sendProjectKnowledgeChunk(parameters, options),
    ),
});

/**
 * A Project's knowledge files: a read, and two changes a person previews,
 * then confirms. An add opens an upload on confirmation, sends its chunks and
 * lands them on commit; a removal lands on confirmation.
 */
export const makeProjectKnowledgeClient = (node: CliNodeOperations) => ({
  ...readsAndPreviews(node),
  ...uploadSteps(node),
  confirmProjectKnowledgeRemove: (
    input: ProjectKnowledgeRemoveConfirmParameters,
  ) =>
    node.runValidatedNodeOperation(
      input,
      projectKnowledgeRemoveConfirmParametersSchema,
      (client, parameters, options) =>
        client.confirmProjectKnowledgeRemove(parameters, options),
      { commandId: input.commandId },
    ),
});

export type ProjectKnowledgeCliDependencies = ReturnType<
  typeof makeProjectKnowledgeClient
>;
