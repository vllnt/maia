import { randomBytes } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import type { InvocationContextShowResult } from "@maiaos/protocol";
import { Effect, FileSystem, type Semaphore } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../runtime/errors/index.js";
import { wrapStoreWriteAtLock } from "../storage/journal/index.js";

import type { ProjectLinksRequest, ProjectLinksResult } from "./contract.js";
import { executeProjectLinksStoreRequest } from "./store.js";

export type ProjectLinksDatabaseOperations = {
  readonly executeProjectLinksRequest: (
    actorId: string,
    request: ProjectLinksRequest,
  ) => Effect.Effect<ProjectLinksResult, NodeRuntimeError>;
};

/**
 * Project link requests share the Node's single writer, so a read sees each
 * committed change. Each Node holds one wrapper: a second would mint its own
 * proof key and retire this one's proofs.
 */
export const makeProjectLinksDatabaseOperations = (
  database: DatabaseSync,
  semaphore: Semaphore.Semaphore,
): ProjectLinksDatabaseOperations => {
  const proofKey = randomBytes(32);
  return {
    executeProjectLinksRequest: (actorId, request) =>
      wrapStoreWriteAtLock(semaphore, Effect.void, (sampleNow) =>
        executeProjectLinksStoreRequest(
          {
            actorId,
            database,
            mintLinkId: () => `link_${randomBytes(16).toString("hex")}`,
            proofKey,
            sampleNow,
          },
          request,
        ),
      ),
  };
};

export type ProjectLinksRequestServices = {
  /** The caller as the Node transport authenticated it. */
  readonly client: Effect.Effect<InvocationContextShowResult, NodeRuntimeError>;
  readonly database: ProjectLinksDatabaseOperations;
};

const operatorRequired = () =>
  makeNodeRuntimeError(
    "authentication_failed",
    "Project links require an authenticated operator without an Invocation attachment.",
  );

const folderUnreadable = () =>
  makeNodeRuntimeError(
    "path_invalid",
    "The folder is missing, is not a folder, or this Node may not read it.",
  );

/**
 * The folder a preview links, when it links one. Confirm does not look
 * again: a retry of a confirmed link must get its receipt even after the
 * folder went, and a link to a folder that went grants nothing.
 */
const previewedFolder = (request: ProjectLinksRequest): string | undefined => {
  if (request.method !== "project.links.change.preview") return undefined;
  const { change } = request.parameters;
  return change.kind === "link" && change.target.kind === "folder"
    ? change.target.path
    : undefined;
};

/**
 * A folder link names a folder on this Node's own machine: it must exist,
 * be a folder and be readable by the Node. A Node never checks or lists
 * another machine's paths.
 */
const requireReadableFolder = (
  path: string,
): Effect.Effect<void, NodeRuntimeError, FileSystem.FileSystem> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const info = yield* fs.stat(path);
    if (info.type !== "Directory")
      return yield* Effect.fail(folderUnreadable());
    yield* fs.access(path, { readable: true });
  }).pipe(
    Effect.catchTag("PlatformError", () => Effect.fail(folderUnreadable())),
  );

/**
 * Precondition: the Node transport authenticated the profile's operator, a
 * person. Every Project link operation needs that operator; an attached
 * principal is never upgraded. A link grants nothing: reaching a linked
 * folder still takes this Node's own authority.
 */
export const executeProjectLinksRequest = Effect.fn(
  "ProjectLinks.executeRequest",
)(function* (
  services: ProjectLinksRequestServices,
  request: ProjectLinksRequest,
  invocationCredential?: Uint8Array,
): Effect.fn.Return<
  ProjectLinksResult,
  NodeRuntimeError,
  FileSystem.FileSystem
> {
  if (invocationCredential !== undefined)
    return yield* Effect.fail(operatorRequired());
  const client = yield* services.client;
  if (client.attachmentUsed || client.principal.kind !== "client")
    return yield* Effect.fail(operatorRequired());
  const folder = previewedFolder(request);
  if (folder !== undefined) yield* requireReadableFolder(folder);
  return yield* services.database.executeProjectLinksRequest(
    client.actorId,
    request,
  );
});
