import { randomBytes } from "node:crypto";

import {
  type InvocationContextShowResult,
  projectLinksChangeConfirmParametersSchema,
} from "@maiaos/protocol";
import { Effect, FileSystem, type Semaphore } from "effect";

import { kernelCall, type KernelOperation } from "../kernel/index.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../runtime/errors/index.js";
import { wrapStoreWriteAtLock } from "../storage/journal/index.js";

import {
  parseProjectLinksRequest,
  type ProjectLinksRequest,
  type ProjectLinksResult,
} from "./contract.js";
import {
  type ChangeConfirmRequest,
  inWriteTransaction,
  type ProjectLinksStoreContext,
  staleProof,
} from "./preview.js";
import {
  applyLinkChange,
  confirmsPreviewedIntent,
  executeProjectLinksStoreRequest,
  type ProjectLinksStoreRequest,
  replayLinkChange,
} from "./store.js";

/** Who changes a Project's links: the Node's operator, a person. */
export type ProjectLinksCaller = { readonly actorId: string };

/** `project.links.change.confirm` as the kernel runs it. */
export type ProjectLinksConfirmOperation = KernelOperation<
  ProjectLinksCaller,
  ChangeConfirmRequest["parameters"],
  ProjectLinksResult
>;

export type ProjectLinksDatabaseOperations = {
  /** The one confirm path; tests drive the kernel with it directly. */
  readonly confirmProjectLinksChange: ProjectLinksConfirmOperation;
  /** A list or a preview at the Node's single writer lock. */
  readonly executeProjectLinksRequest: (
    actorId: string,
    request: ProjectLinksStoreRequest,
  ) => Effect.Effect<ProjectLinksResult, NodeRuntimeError>;
};

const confirmRequest = (
  parameters: ChangeConfirmRequest["parameters"],
): ChangeConfirmRequest => ({
  method: "project.links.change.confirm",
  parameters,
});

type ContextOf = (
  actorId: string,
  sampleNow: () => string,
) => ProjectLinksStoreContext;

/** The replay and the change share one immediate transaction, whose clock reads after the writer lock. */
const confirmWith = (
  semaphore: Semaphore.Semaphore,
  contextOf: ContextOf,
): ProjectLinksConfirmOperation => ({
  authorize: () => Effect.void,
  method: "project.links.change.confirm",
  parameters: projectLinksChangeConfirmParametersSchema,
  transact: (caller, body) =>
    wrapStoreWriteAtLock(semaphore, Effect.void, (sampleNow) =>
      inWriteTransaction(contextOf(caller.actorId, sampleNow), (write) =>
        body({
          apply: (parameters) =>
            applyLinkChange(write, confirmRequest(parameters)),
          replay: (parameters) =>
            replayLinkChange(write, confirmRequest(parameters)),
        }),
      ),
    ),
  verify: (caller, parameters) =>
    confirmsPreviewedIntent(caller.actorId, parameters)
      ? Effect.void
      : Effect.fail(staleProof()),
});

/**
 * Project link requests share the Node's single writer, so a read sees each
 * committed change. Each Node holds one wrapper: a second would mint its own
 * proof key and retire this one's proofs.
 */
export const makeProjectLinksDatabaseOperations = (
  database: ProjectLinksStoreContext["database"],
  semaphore: Semaphore.Semaphore,
): ProjectLinksDatabaseOperations => {
  const proofKey = randomBytes(32);
  const contextOf: ContextOf = (actorId, sampleNow) => ({
    actorId,
    database,
    mintLinkId: () => `link_${randomBytes(16).toString("hex")}`,
    proofKey,
    sampleNow,
  });
  return {
    confirmProjectLinksChange: confirmWith(semaphore, contextOf),
    executeProjectLinksRequest: (actorId, request) =>
      wrapStoreWriteAtLock(semaphore, Effect.void, (sampleNow) =>
        executeProjectLinksStoreRequest(contextOf(actorId, sampleNow), request),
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

/** The operator, or a refusal: an attached principal is never upgraded. */
const operatorCaller = (
  services: ProjectLinksRequestServices,
  invocationCredential: Uint8Array | undefined,
): Effect.Effect<ProjectLinksCaller, NodeRuntimeError> =>
  invocationCredential === undefined
    ? Effect.flatMap(services.client, (client) =>
        client.attachmentUsed || client.principal.kind !== "client"
          ? Effect.fail(operatorRequired())
          : Effect.succeed({ actorId: client.actorId }),
      )
    : Effect.fail(operatorRequired());

/** The whole request decodes with the protocol payload schema, before the kernel and the writer lock. */
const decodeRequest = (request: ProjectLinksRequest) =>
  Effect.try({
    catch: () =>
      makeNodeRuntimeError(
        "frame_invalid",
        "The Project link request is invalid.",
      ),
    try: () => parseProjectLinksRequest(request),
  });

/**
 * Precondition: the Node transport authenticated the profile's operator, a
 * person. Every Project link operation needs that operator; an attached
 * principal is never upgraded. A confirmation runs through the kernel. A
 * link grants nothing: reaching a linked folder still takes this Node's own
 * authority.
 */
export const executeProjectLinksRequest = Effect.fn(
  "ProjectLinks.executeRequest",
)(function* (
  services: ProjectLinksRequestServices,
  input: ProjectLinksRequest,
  invocationCredential?: Uint8Array,
): Effect.fn.Return<
  ProjectLinksResult,
  NodeRuntimeError,
  FileSystem.FileSystem
> {
  const request = yield* decodeRequest(input);
  const authenticate = operatorCaller(services, invocationCredential);
  if (request.method === "project.links.change.confirm")
    return yield* kernelCall(services.database.confirmProjectLinksChange, {
      authenticate,
      input: request.parameters,
    });
  const { actorId } = yield* authenticate;
  const folder = previewedFolder(request);
  if (folder !== undefined) yield* requireReadableFolder(folder);
  return yield* services.database.executeProjectLinksRequest(actorId, request);
});
