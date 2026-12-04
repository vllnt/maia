import { localNodeRequestPayloadSchema } from "@maiaos/protocol";

import {
  asNodeRuntimeError,
  makeNodeRuntimeError,
} from "../runtime/errors/index.js";

import { listPages, pageHistory, showPage } from "./reads.js";
import {
  isProjectPageRequest,
  type ProjectPageRequest,
  type ProjectPageResult,
  type ProjectPageStoreContext,
} from "./stored/index.js";
import { reorderPages } from "./write/index.js";
import {
  archivePage,
  createPage,
  patchPage,
  restorePage,
} from "./write/index.js";

/** The protocol schema owns every bound: block bodies, counts and ids. */
const decodeRequest = (request: ProjectPageRequest): ProjectPageRequest => {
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

const dispatch = (
  context: ProjectPageStoreContext,
  request: ProjectPageRequest,
): ProjectPageResult => {
  switch (request.method) {
    case "project.page.list":
      return listPages(context, request.parameters);
    case "project.page.show":
      return showPage(context, request.parameters);
    case "project.page.history":
      return pageHistory(context, request.parameters);
    case "project.page.create":
      return createPage(context, request);
    case "project.page.patch":
      return patchPage(context, request);
    case "project.page.archive":
      return archivePage(context, request);
    case "project.page.restore":
      return restorePage(context, request);
    case "project.page.reorder":
      return reorderPages(context, request);
  }
};

/** One request against the store; every failure leaves as a typed Node error. */
export const executeProjectPageStoreRequest = (
  context: ProjectPageStoreContext,
  input: ProjectPageRequest,
): ProjectPageResult => {
  const request = decodeRequest(input);
  try {
    return dispatch(context, request);
  } catch (error) {
    throw asNodeRuntimeError(
      error,
      "storage_failed",
      "The Project page request could not be completed.",
    );
  }
};
