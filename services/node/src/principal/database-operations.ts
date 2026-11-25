import { randomBytes } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import { Effect, type Semaphore } from "effect";

import { wrapStoreWriteAtLock } from "../storage/journal/index.js";

import {
  confirmPrincipal,
  previewPrincipal,
  type PrincipalConfirmation,
  type PrincipalStoreContext,
  resolveBotToken,
  showPrincipals,
} from "./store.js";

/** What mints a bot's ID and its token: 128 and 256 random bits from the platform's random source. */
const randomMint = () => ({
  id: () => `principal_${randomBytes(16).toString("hex")}`,
  secret: () => randomBytes(32).toString("base64url"),
});

/**
 * Principal requests share the Node's single writer, so a read sees each
 * committed change. Each Node holds one proof key: a second would mint its own
 * and retire this one's proofs. `mint` is for tests that need deterministic
 * IDs and tokens.
 */
export const makePrincipalDatabaseOperations = (
  database: DatabaseSync,
  semaphore: Semaphore.Semaphore,
  mint: PrincipalStoreContext["mint"] = randomMint(),
) => {
  const proofKey = randomBytes(32);
  const atLock = <TValue>(
    actorId: string,
    body: (context: PrincipalStoreContext) => TValue,
  ) =>
    wrapStoreWriteAtLock(semaphore, Effect.void, (sampleNow) =>
      body({ actorId, database, mint, proofKey, sampleNow }),
    );
  return {
    confirmPrincipal: (actorId: string, request: PrincipalConfirmation) =>
      atLock(actorId, (context) => confirmPrincipal(context, request)),
    previewPrincipal: (
      actorId: string,
      input: Parameters<typeof previewPrincipal>[1],
    ) => atLock(actorId, (context) => previewPrincipal(context, input)),
    resolveBotToken: (token: string) =>
      atLock("principal", () => resolveBotToken(database, token)),
    showPrincipals: wrapStoreWriteAtLock(semaphore, Effect.void, () =>
      showPrincipals(database),
    ),
  };
};

export type PrincipalDatabaseOperations = ReturnType<
  typeof makePrincipalDatabaseOperations
>;
