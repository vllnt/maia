import type { DatabaseSync } from "node:sqlite";

import type { VoicePiRelayParameters } from "@maiaos/protocol";
import { Effect, type Semaphore } from "effect";

import {
  acknowledgeVoicePiRelay,
  claimPreparedVoicePiRelay,
  dispatchManagedVoiceTurn,
  fenceVoicePiRelayOutcomeUnknown,
  prepareVoicePiRelay,
  previewManagedVoiceTurn,
  previewVoicePiRelay,
  readVoicePiRelay,
  reconcileInFlightVoicePiRelays,
  reconcileVoicePiRelay,
  type VoicePiRelayDatabaseOperations,
} from "../../voice/index.js";
import { wrapStoreRead, wrapStoreWrite } from "../journal/index.js";

const relayWrite = <TValue>(
  semaphore: Semaphore.Semaphore,
  operation: (recordedAt: string) => TValue,
) => wrapStoreWrite(semaphore, Effect.void, operation);

const makeVoicePiRelayLifecycleWrites = (
  database: DatabaseSync,
  semaphore: Semaphore.Semaphore,
) => ({
  acknowledgeVoicePiRelay: (commandId: string) =>
    relayWrite(semaphore, (recordedAt) =>
      acknowledgeVoicePiRelay(database, commandId, recordedAt),
    ),
  claimPreparedVoicePiRelay: (parameters: VoicePiRelayParameters) =>
    relayWrite(semaphore, (recordedAt) =>
      claimPreparedVoicePiRelay(database, parameters, recordedAt),
    ),
  dispatchManagedVoiceTurn: (
    input: Parameters<typeof dispatchManagedVoiceTurn>[1],
  ) =>
    relayWrite(semaphore, (recordedAt) =>
      dispatchManagedVoiceTurn(database, input, recordedAt),
    ),
  fenceVoicePiRelayOutcomeUnknown: (commandId: string) =>
    relayWrite(semaphore, (recordedAt) =>
      fenceVoicePiRelayOutcomeUnknown(database, commandId, recordedAt),
    ),
  prepareVoicePiRelay: (input: Parameters<typeof prepareVoicePiRelay>[1]) =>
    relayWrite(semaphore, (recordedAt) =>
      prepareVoicePiRelay(database, input, recordedAt),
    ),
});

const makeVoicePiRelayAuthorityOperations = (
  database: DatabaseSync,
  semaphore: Semaphore.Semaphore,
) => ({
  previewManagedVoiceTurn: (
    input: Parameters<typeof previewManagedVoiceTurn>[1],
  ) =>
    relayWrite(semaphore, (recordedAt) =>
      previewManagedVoiceTurn(database, input, recordedAt),
    ),
  previewVoicePiRelay: (input: Parameters<typeof previewVoicePiRelay>[1]) =>
    relayWrite(semaphore, (recordedAt) =>
      previewVoicePiRelay(database, input, recordedAt),
    ),
  readVoicePiRelay: (commandId: string) =>
    wrapStoreRead(() => readVoicePiRelay(database, commandId)),
  reconcileInFlightVoicePiRelays: () =>
    relayWrite(semaphore, (recordedAt) =>
      reconcileInFlightVoicePiRelays(database, recordedAt),
    ),
  reconcileVoicePiRelay: (commandId: string) =>
    relayWrite(semaphore, (recordedAt) =>
      reconcileVoicePiRelay(database, commandId, recordedAt),
    ),
});

export const makeVoicePiRelayDatabaseOperations = (
  database: DatabaseSync,
  semaphore: Semaphore.Semaphore,
): VoicePiRelayDatabaseOperations => ({
  ...makeVoicePiRelayAuthorityOperations(database, semaphore),
  ...makeVoicePiRelayLifecycleWrites(database, semaphore),
});

export { type VoicePiRelayDatabaseOperations } from "../../voice/index.js";
