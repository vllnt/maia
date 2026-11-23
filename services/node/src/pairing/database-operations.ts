import { randomBytes } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import { Effect, type Semaphore } from "effect";

import { wrapStoreWriteAtLock } from "../storage/journal/index.js";

import {
  confirmPairing,
  endPanelSession,
  type PairingConfirmation,
  type PairingRedeemInput,
  type PairingStoreContext,
  previewPairing,
  redeemPairing,
  resolvePairingDigest,
  resolvePairingSecret,
  showPairings,
  startPanelSession,
} from "./store.js";

/** What mints a pairing's ID and its secrets: 128 and 256 random bits. */
const randomMint = () => ({
  id: () => `pairing_${randomBytes(16).toString("hex")}`,
  secret: () => randomBytes(32).toString("base64url"),
});

/**
 * Each Node holds one proof key: a second would mint its own and retire this
 * one's proofs. Every operation runs at the Node's single writer lock.
 */
const makeAtLock = (
  database: DatabaseSync,
  semaphore: Semaphore.Semaphore,
  mint: PairingStoreContext["mint"],
) => {
  const proofKey = randomBytes(32);
  return <TValue>(
    actorId: string,
    body: (context: PairingStoreContext) => TValue,
  ) =>
    wrapStoreWriteAtLock(semaphore, Effect.void, (sampleNow) =>
      body({ actorId, database, mint, proofKey, sampleNow }),
    );
};

/** The local web panel's sessions (#389): a sign-in with a one-time code, a session by its digest and a sign-out. */
const panelOperations = (
  database: DatabaseSync,
  atLock: ReturnType<typeof makeAtLock>,
) => ({
  endPanelSession: (digest: string) =>
    atLock("pairing", (context) => endPanelSession(context, digest)),
  resolvePairingDigest: (digest: string) =>
    atLock("pairing", (context) =>
      resolvePairingDigest(database, digest, context.sampleNow()),
    ),
  startPanelSession: (code: string) =>
    atLock("pairing", (context) => startPanelSession(context, code)),
});

/**
 * Pairing requests share the Node's single writer, so a read sees each committed
 * change. `mint` is for tests that need deterministic IDs and secrets.
 */
export const makePairingDatabaseOperations = (
  database: DatabaseSync,
  semaphore: Semaphore.Semaphore,
  mint: PairingStoreContext["mint"] = randomMint(),
) => {
  const atLock = makeAtLock(database, semaphore, mint);
  return {
    confirmPairing: (actorId: string, request: PairingConfirmation) =>
      atLock(actorId, (context) => confirmPairing(context, request)),
    previewPairing: (
      actorId: string,
      input: Parameters<typeof previewPairing>[1],
    ) => atLock(actorId, (context) => previewPairing(context, input)),
    redeemPairing: (input: PairingRedeemInput) =>
      atLock(`pairing:${input.pairingId}`, (context) =>
        redeemPairing(context, input),
      ),
    resolvePairingSecret: (secret: string) =>
      atLock("pairing", (context) =>
        resolvePairingSecret(database, secret, context.sampleNow()),
      ),
    showPairings: wrapStoreWriteAtLock(semaphore, Effect.void, (sampleNow) =>
      showPairings(database, sampleNow()),
    ),
    ...panelOperations(database, atLock),
  };
};

export type PairingDatabaseOperations = ReturnType<
  typeof makePairingDatabaseOperations
>;
