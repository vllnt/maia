import { localNodeRequestPayloadSchema } from "@maiaos/protocol";

import {
  asNodeRuntimeError,
  makeNodeRuntimeError,
} from "../../runtime/errors/index.js";
import {
  type InteractionRequest,
  type InteractionResult,
  type InteractionStoreContext,
  isInteractionRequest,
} from "../base/index.js";
import { listInteractions, showInteraction } from "../base/index.js";

import { mutateInteraction } from "./mutations.js";

const decodeRequest = (request: InteractionRequest): InteractionRequest => {
  try {
    const parsed = localNodeRequestPayloadSchema.parse(request);
    if (isInteractionRequest(parsed)) return parsed;
  } catch {
    throw makeNodeRuntimeError(
      "frame_invalid",
      "The interaction request is invalid.",
    );
  }
  throw makeNodeRuntimeError(
    "frame_invalid",
    "The interaction method is invalid.",
  );
};
export const executeInteractionStoreRequest = (
  context: InteractionStoreContext,
  input: InteractionRequest,
): InteractionResult => {
  const request = decodeRequest(input);
  try {
    if (request.method === "interaction.list")
      return listInteractions(context, request.parameters);
    if (request.method === "interaction.show")
      return showInteraction(context, request.parameters.interactionId);
    return mutateInteraction(context, request);
  } catch (error) {
    throw asNodeRuntimeError(
      error,
      "storage_failed",
      "The interaction request could not be completed.",
    );
  }
};
