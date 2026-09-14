import type { DatabaseSync } from "node:sqlite";

import { DateTime, Effect, type Semaphore } from "effect";

import { issuePreviewProof } from "../application/preview-proof.js";
import { asNodeRuntimeError } from "../runtime/errors.js";

import {
  type AgentWorkerReadBinding,
  confirmAgentPermission,
  dispatchAgentSessionShow,
  previewAgentPermission,
  readAgentPermissionGrant,
} from "./permission-storage.js";

const permissionWriter =
  (semaphore: Semaphore.Semaphore) =>
  <T>(operation: (recordedAt: string) => T) =>
    semaphore.withPermit(
      Effect.gen(function* () {
        const recordedAt = DateTime.formatIso(yield* DateTime.now);
        return yield* Effect.try({
          catch: (error) =>
            asNodeRuntimeError(
              error,
              "storage_failed",
              "The Agent permission could not be persisted.",
            ),
          try: () => operation(recordedAt),
        });
      }),
    );
const read = <T>(operation: () => T, message: string) =>
  Effect.try({
    catch: (error) => asNodeRuntimeError(error, "storage_corrupt", message),
    try: operation,
  });

const preview = (
  database: DatabaseSync,
  write: ReturnType<typeof permissionWriter>,
  input: Omit<Parameters<typeof previewAgentPermission>[1], "proof">,
) =>
  Effect.flatMap(issuePreviewProof, (proof) =>
    write((now) => previewAgentPermission(database, { ...input, proof }, now)),
  );

export const makeAgentPermissionDatabaseOperations = (
  database: DatabaseSync,
  semaphore: Semaphore.Semaphore,
) => {
  const write = permissionWriter(semaphore);
  return {
    confirmAgentPermission: (
      input: Parameters<typeof confirmAgentPermission>[1],
    ) => write((now) => confirmAgentPermission(database, input, now)),
    dispatchAgentSessionShow: (binding: AgentWorkerReadBinding) =>
      semaphore.withPermit(
        read(
          () => dispatchAgentSessionShow(database, binding),
          "The Agent operation could not be dispatched.",
        ),
      ),
    previewAgentPermission: (
      input: Omit<Parameters<typeof previewAgentPermission>[1], "proof">,
    ) => preview(database, write, input),
    readAgentPermissionGrant: (sessionId: string) =>
      read(
        () => readAgentPermissionGrant(database, sessionId),
        "The Agent permission could not be read.",
      ),
  };
};
export type AgentPermissionDatabaseOperations = ReturnType<
  typeof makeAgentPermissionDatabaseOperations
>;
