import { localNodeRequestPayloadSchema } from "@maiaos/protocol";

import {
  asNodeRuntimeError,
  makeNodeRuntimeError,
} from "../../runtime/errors/index.js";
import {
  isProjectPageRequest,
  type ProjectPageReadRequest,
  type ProjectPageRequest,
  type ProjectPageResult,
  type ProjectPageStoreContext,
} from "../stored/index.js";

import { listPages, pageHistory, showPage } from "./reads.js";

/** The protocol schema owns every bound: block bodies, counts and ids. */
export const decodeProjectPageRequest = (
  request: ProjectPageRequest,
): ProjectPageRequest => {
  try {
    const parsed = localNodeRequestPayloadSchema.parse(request);
    if (isProjectPageRequest(parsed)) return parsed;
  } catch {
    throw makeNodeRuntimeError(
      "frame_invalid",
      "The Project page request is invalid.",
    );
  }
  throw makeNodeRuntimeError(
    "frame_invalid",
    "The Project page method is invalid.",
  );
};

/** A failure of a Page request as a typed Node error. */
export const projectPageStoreError = (error: unknown) =>
  asNodeRuntimeError(
    error,
    "storage_failed",
    "The Project page request could not be completed.",
  );

/** One decoded read against the store; every failure leaves as a typed Node error. */
export const executeProjectPageStoreRequest = (
  context: ProjectPageStoreContext,
  request: ProjectPageReadRequest,
): ProjectPageResult => {
  try {
    switch (request.method) {
      case "project.page.list":
        return listPages(context, request.parameters);
      case "project.page.show":
        return showPage(context, request.parameters);
      case "project.page.history":
        return pageHistory(context, request.parameters);
    }
  } catch (error) {
    throw projectPageStoreError(error);
  }
};
