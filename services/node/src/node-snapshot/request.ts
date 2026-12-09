import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import type {
  LocalNodeRequestPayload,
  LocalNodeSuccessResult,
  NodeSnapshotCreateResult,
  NodeSnapshotRestorePreviewParameters,
  NodeSnapshotRestorePreviewResult,
} from "@maiaos/protocol";
import { DateTime, Effect } from "effect";

import { showAuthenticatedClientContext } from "../invocation-context/index.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../runtime/errors/index.js";
import type { NodeDatabaseResource } from "../storage/database/index.js";

import { checkSnapshot, writeSnapshot } from "./file.js";
import { confirmRestore, previewRestore, requireReadable } from "./restore.js";

export type NodeSnapshotRequestServices = {
  readonly database: Pick<NodeDatabaseResource, "health" | "snapshot">;
  /** The version this Node runs, which the manifest records. */
  readonly maiaVersion: string;
  readonly profile: string;
};

type NodeSnapshotRequest = Extract<
  LocalNodeRequestPayload,
  { readonly method: `node.snapshot.${string}` }
>;
type NodeSnapshotResult = Extract<
  LocalNodeSuccessResult,
  { readonly method: `node.snapshot.${string}` }
>;

const operatorRequired = () =>
  makeNodeRuntimeError(
    "authentication_failed",
    "Node snapshots require an authenticated operator without an Invocation attachment.",
  );

const create = (
  services: NodeSnapshotRequestServices,
  path: string,
): Effect.Effect<NodeSnapshotCreateResult, NodeRuntimeError> =>
  Effect.gen(function* () {
    const createdAt = DateTime.formatIso(yield* DateTime.now);
    const written = yield* writeSnapshot({
      createdAt,
      nodeVersion: services.maiaVersion,
      path,
      source: services.database.snapshot,
    });
    return { ...written, method: "node.snapshot.create" as const, path };
  }).pipe(Effect.provide(NodeFileSystem.layer));

/**
 * Checks the file and compares it with this Node. This Node cannot restore a
 * snapshot whose schema is newer than the one it reads, so the preview fails;
 * the next start migrates an older one. It names the live Sessions that block
 * a restore and the secrets a person enters again after one; with a command
 * it carries the confirmation.
 */
const preview = (
  services: NodeSnapshotRequestServices,
  actorId: string,
  { commandId, path }: NodeSnapshotRestorePreviewParameters,
): Effect.Effect<NodeSnapshotRestorePreviewResult, NodeRuntimeError> =>
  Effect.gen(function* () {
    const { manifest, offset } = yield* checkSnapshot(path);
    const { schemaVersion } = services.database.health();
    yield* requireReadable(manifest, schemaVersion);
    const counts = yield* services.database.snapshot.countRows;
    const restore = yield* previewRestore(services.database, {
      actorId,
      ...(commandId === undefined ? {} : { commandId }),
      manifest,
      offset,
      path,
    });
    return {
      ...restore,
      current: { counts, nodeVersion: services.maiaVersion, schemaVersion },
      manifest,
      method: "node.snapshot.restore.preview" as const,
      migrates: manifest.schemaVersion < schemaVersion,
      path,
    };
  }).pipe(Effect.provide(NodeFileSystem.layer));

/**
 * Precondition: the Node transport authenticated the profile's operator. A
 * snapshot reads the whole store and names files on the Node's disk, so an
 * attached principal or an Invocation credential never reaches it.
 */
export const executeNodeSnapshotRequest = Effect.fn(
  "NodeSnapshot.executeRequest",
)(function* (
  services: NodeSnapshotRequestServices,
  request: NodeSnapshotRequest,
  invocationCredential?: Uint8Array,
): Effect.fn.Return<NodeSnapshotResult, NodeRuntimeError> {
  if (invocationCredential !== undefined)
    return yield* Effect.fail(operatorRequired());
  const client = yield* showAuthenticatedClientContext(services.profile);
  if (client.attachmentUsed || client.principal.kind !== "client")
    return yield* Effect.fail(operatorRequired());
  switch (request.method) {
    case "node.snapshot.create":
      return yield* create(services, request.parameters.path);
    case "node.snapshot.restore.preview":
      return yield* preview(services, client.actorId, request.parameters);
    case "node.snapshot.restore.confirm":
      return yield* confirmRestore(
        services.database,
        client.actorId,
        request.parameters,
      ).pipe(Effect.provide(NodeFileSystem.layer));
  }
});
