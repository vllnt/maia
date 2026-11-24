import { localNodeRequestPayloadSchema } from "@maiaos/protocol";

import {
  asNodeRuntimeError,
  makeNodeRuntimeError,
} from "../runtime/errors/index.js";

import { listKnowledge } from "./read/index.js";
import {
  isProjectKnowledgeRequest,
  type ProjectKnowledgeOperatorRequest,
  type ProjectKnowledgeOperatorResult,
  type ProjectKnowledgeStoreContext,
} from "./stored/index.js";
import {
  commitAdd,
  confirmAdd,
  confirmRemove,
  previewAdd,
  previewRemove,
  receiveChunk,
} from "./write/index.js";

/** The protocol schema owns every bound, the manifest and the chunk included. */
const decodeRequest = (
  request: ProjectKnowledgeOperatorRequest,
): ProjectKnowledgeOperatorRequest => {
  try {
    const parsed = localNodeRequestPayloadSchema.parse(request);
    if (
      isProjectKnowledgeRequest(parsed) &&
      parsed.method !== "project.knowledge.search"
    )
      return parsed;
  } catch {
    throw makeNodeRuntimeError(
      "frame_invalid",
      "The Project knowledge request is invalid.",
    );
  }
  throw makeNodeRuntimeError(
    "frame_invalid",
    "The Project knowledge method is invalid.",
  );
};

const dispatch = (
  context: ProjectKnowledgeStoreContext,
  request: ProjectKnowledgeOperatorRequest,
): ProjectKnowledgeOperatorResult => {
  switch (request.method) {
    case "project.knowledge.add.chunk":
      return receiveChunk(context, request);
    case "project.knowledge.add.commit":
      return commitAdd(context, request);
    case "project.knowledge.add.confirm":
      return confirmAdd(context, request);
    case "project.knowledge.add.preview":
      return previewAdd(context, request);
    case "project.knowledge.list":
      return listKnowledge(context, request);
    case "project.knowledge.remove.confirm":
      return confirmRemove(context, request);
    case "project.knowledge.remove.preview":
      return previewRemove(context, request);
  }
};

/** One operator request against the store; every failure leaves as a typed Node error. */
export const executeProjectKnowledgeStoreRequest = (
  context: ProjectKnowledgeStoreContext,
  input: ProjectKnowledgeOperatorRequest,
): ProjectKnowledgeOperatorResult => {
  const request = decodeRequest(input);
  try {
    return dispatch(context, request);
  } catch (error) {
    throw asNodeRuntimeError(
      error,
      "storage_failed",
      "The Project knowledge request could not be completed.",
    );
  }
};
