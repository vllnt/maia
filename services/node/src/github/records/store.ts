import { localNodeRequestPayloadSchema } from "@maiaos/protocol";

import {
  asNodeRuntimeError,
  makeNodeRuntimeError,
} from "../../runtime/errors/index.js";

import {
  type GithubRequest,
  type GithubResult,
  type GithubStoreContext,
  type GithubStoreRequest,
  isGithubChecksRequest,
  isGithubRequest,
} from "./contract.js";
import { mutateGithub, replayGithubMutation } from "./mutations.js";
import { showConnections, showStatus } from "./reads.js";

/** A request the store runs; a checks request is the checks module's and fails as invalid here. */
const decodeRequest = (request: GithubRequest): GithubStoreRequest => {
  try {
    const parsed = localNodeRequestPayloadSchema.parse(request);
    if (isGithubRequest(parsed) && !isGithubChecksRequest(parsed))
      return parsed;
  } catch {
    throw makeNodeRuntimeError(
      "frame_invalid",
      "The GitHub request is invalid.",
    );
  }
  throw makeNodeRuntimeError("frame_invalid", "The GitHub method is invalid.");
};

/** A change's first result when an earlier request carried its command id; a read or a new command gives none. */
export const replayGithubStoreRequest = (
  context: Pick<GithubStoreContext, "actorId" | "database">,
  input: GithubRequest,
): GithubResult | undefined => {
  const request = decodeRequest(input);
  if (request.method === "connection.github.show") return undefined;
  if (request.method === "pr.status") return undefined;
  try {
    return replayGithubMutation(context, request);
  } catch (error) {
    throw asNodeRuntimeError(
      error,
      "storage_failed",
      "The GitHub request could not be completed.",
    );
  }
};

/** One request against the store; the private key never reaches it past validation. */
export const executeGithubStoreRequest = (
  context: GithubStoreContext,
  input: GithubRequest,
): GithubResult => {
  const request = decodeRequest(input);
  try {
    if (request.method === "connection.github.show")
      return showConnections(context, request.parameters.connectionId);
    if (request.method === "pr.status")
      return showStatus(context, request.parameters.sessionId);
    return mutateGithub(context, request);
  } catch (error) {
    throw asNodeRuntimeError(
      error,
      "storage_failed",
      "The GitHub request could not be completed.",
    );
  }
};
