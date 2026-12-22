import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import type {
  LocalNodeRequestPayload,
  LocalNodeSuccessResult,
} from "@maiaos/protocol";
import { Effect, type FileSystem, type Layer } from "effect";

import { showAuthenticatedClientContext } from "../../invocation-context/index.js";
import { readOverview } from "../../remote/update/index.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";

import {
  applyOperations,
  pauseOf,
  policySetOf,
  resumeOf,
  rollbackOperations,
} from "./changes.js";
import { hostOn } from "./host.js";
import {
  checkOf,
  type NodeUpdateStores,
  policyReadOf,
  statusOf,
} from "./reads.js";

/**
 * The updater of this Node's profile on its machine: its pause flag, policy
 * and state live in the profile's updater folder, the same files `maia-node
 * remote pause --profile` and the profile's timer use, so a request here and a
 * command in a shell act on one updater.
 * `current` is the version this Node runs and `profile` the one it serves.
 */
export const makeNodeUpdate = (
  database: NodeUpdateStores,
  identity: { readonly current: string; readonly profile: string },
  host: Layer.Layer<FileSystem.FileSystem> = NodeFileSystem.layer,
) => {
  const onHost = hostOn(host, identity.profile);
  return {
    ...applyOperations(database, onHost),
    ...rollbackOperations(database, onHost),
    check: checkOf(database, onHost, identity),
    pause: pauseOf(database, onHost),
    policy: policyReadOf(database, onHost),
    resume: resumeOf(database, onHost),
    setPolicy: policySetOf(database, onHost),
    show: Effect.zipWith(
      database.readNodeUpdateRevision,
      onHost(readOverview),
      (revision, overview) => ({ ...overview, revision }),
    ),
    status: statusOf(database, onHost, identity.profile),
  };
};

type NodeUpdateService = ReturnType<typeof makeNodeUpdate>;

export type NodeUpdateRequestServices = {
  readonly database: NodeUpdateStores;
  /** The files the updater reads and writes; the Node's own home unless a test supplies one. */
  readonly host?: Layer.Layer<FileSystem.FileSystem>;
  /** The version this Node runs, which `node.update.check` reports as current. */
  readonly maiaVersion: string;
  readonly profile: string;
};

type NodeUpdateRequest = Extract<
  LocalNodeRequestPayload,
  { readonly method: `node.update.${string}` }
>;
type NodeUpdateResult = Extract<
  LocalNodeSuccessResult,
  { readonly method: `node.update.${string}` }
>;

const tagged =
  <TMethod extends string>(method: TMethod) =>
  <TResult extends object>(effect: Effect.Effect<TResult, NodeRuntimeError>) =>
    Effect.map(effect, (result) => ({ ...result, method }));

type NodeUpdateChange = Extract<
  NodeUpdateRequest,
  {
    readonly method:
      `node.update.apply.${string}` | `node.update.rollback.${string}`;
  }
>;

/** The two-phase changes: a rollback and an install, each a preview then a confirmation. */
const runChange = (
  update: NodeUpdateService,
  actorId: string,
  request: NodeUpdateChange,
): Effect.Effect<NodeUpdateResult, NodeRuntimeError> => {
  switch (request.method) {
    case "node.update.rollback.preview":
      return tagged(request.method)(
        update.previewRollback(actorId, request.parameters),
      );
    case "node.update.rollback.confirm":
      return tagged(request.method)(
        update.confirmRollback(actorId, request.parameters),
      );
    case "node.update.apply.preview":
      return tagged(request.method)(
        update.previewApply(actorId, request.parameters),
      );
    case "node.update.apply.confirm":
      return tagged(request.method)(
        update.confirmApply(actorId, request.parameters),
      );
  }
};

const run = (
  update: NodeUpdateService,
  actorId: string,
  request: NodeUpdateRequest,
): Effect.Effect<NodeUpdateResult, NodeRuntimeError> => {
  switch (request.method) {
    case "node.update.show":
      return tagged(request.method)(update.show);
    case "node.update.check":
      return tagged(request.method)(update.check);
    case "node.update.status":
      return tagged(request.method)(update.status);
    case "node.update.policy.get":
      return tagged(request.method)(update.policy);
    case "node.update.policy.set":
      return tagged(request.method)(
        update.setPolicy(actorId, request.parameters),
      );
    case "node.update.pause":
      return tagged(request.method)(update.pause(actorId, request.parameters));
    case "node.update.resume":
      return tagged(request.method)(update.resume(actorId, request.parameters));
    case "node.update.rollback.preview":
    case "node.update.rollback.confirm":
    case "node.update.apply.preview":
    case "node.update.apply.confirm":
      return runChange(update, actorId, request);
  }
};

const operatorRequired = () =>
  makeNodeRuntimeError(
    "authentication_failed",
    "Update controls require an authenticated operator without an Invocation attachment.",
  );

/**
 * Precondition: the Node transport authenticated the profile's operator, a
 * person or the coordinator the operator runs. Every update operation, a read
 * as much as a change, needs that operator; an attached principal never
 * upgrades.
 */
export const executeNodeUpdateRequest = Effect.fn("NodeUpdate.executeRequest")(
  function* (
    services: NodeUpdateRequestServices,
    request: NodeUpdateRequest,
    invocationCredential?: Uint8Array,
  ): Effect.fn.Return<NodeUpdateResult, NodeRuntimeError> {
    const { database, host, maiaVersion, profile } = services;
    if (invocationCredential !== undefined)
      return yield* Effect.fail(operatorRequired());
    const client = yield* showAuthenticatedClientContext(profile);
    if (client.attachmentUsed || client.principal.kind !== "client")
      return yield* Effect.fail(operatorRequired());
    return yield* run(
      makeNodeUpdate(database, { current: maiaVersion, profile }, host),
      client.actorId,
      request,
    );
  },
);
