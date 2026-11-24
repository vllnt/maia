import { localNodeRequestPayloadSchema } from "@maiaos/protocol";
import { Option } from "effect";

import {
  asNodeRuntimeError,
  makeNodeRuntimeError,
} from "../runtime/errors/index.js";

import {
  confirmInstructionsChange,
  previewInstructionsChange,
} from "./change.js";
import {
  isProjectInstructionsRequest,
  type ProjectInstructionsRequest,
  type ProjectInstructionsResult,
  type ProjectInstructionsStoreContext,
} from "./contract.js";
import { readProjectInstructions, requireProject } from "./records.js";

/** The protocol schema owns every bound, the text's included. */
const decodeRequest = (
  request: ProjectInstructionsRequest,
): ProjectInstructionsRequest => {
  try {
    const parsed = localNodeRequestPayloadSchema.parse(request);
    if (isProjectInstructionsRequest(parsed)) return parsed;
  } catch {
    throw makeNodeRuntimeError(
      "frame_invalid",
      "The Project instructions request is invalid.",
    );
  }
  throw makeNodeRuntimeError(
    "frame_invalid",
    "The Project instructions method is invalid.",
  );
};

const showInstructions = (
  context: ProjectInstructionsStoreContext,
  projectId: string,
): ProjectInstructionsResult => {
  requireProject(context.database, projectId);
  const record = readProjectInstructions(context.database, projectId);
  return {
    instructions: Option.getOrNull(Option.fromUndefinedOr(record)),
    method: "project.instructions.show",
    projectId,
  };
};

/** One request against the store; every failure leaves as a typed Node error. */
export const executeProjectInstructionsStoreRequest = (
  context: ProjectInstructionsStoreContext,
  input: ProjectInstructionsRequest,
): ProjectInstructionsResult => {
  const request = decodeRequest(input);
  try {
    switch (request.method) {
      case "project.instructions.show":
        return showInstructions(context, request.parameters.projectId);
      case "project.instructions.change.preview":
        return previewInstructionsChange(context, request.parameters);
      case "project.instructions.change.confirm":
        return confirmInstructionsChange(context, request.parameters);
    }
  } catch (error) {
    throw asNodeRuntimeError(
      error,
      "storage_failed",
      "The Project instructions request could not be completed.",
    );
  }
};
