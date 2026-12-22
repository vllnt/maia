import { Context, type Effect, type Redacted } from "effect";

import type { NodeRuntimeError } from "../../runtime/errors/index.js";

/**
 * The name of a secret: the scope that owns it, that owner's identifier and
 * the secret's name. A backend derives its own storage name from this tuple
 * and never from a caller-chosen path.
 */
export type SecretRef = {
  readonly id: string;
  readonly name: string;
  readonly scope: "connection" | "named" | "store" | "trigger";
};

/** `stored` created the secret; `kept` found one and left it unchanged. */
export type SecretCustody = "kept" | "stored";

/**
 * One owner of secret custody. `put` creates and never replaces, so a retry
 * cannot swap a key, and the service offers no delete. `get` fails closed on
 * anything it cannot read back whole. Values stay `Redacted` and never reach
 * an error.
 */
export type SecretStoreService = {
  readonly get: (
    ref: SecretRef,
  ) => Effect.Effect<Redacted.Redacted, NodeRuntimeError>;
  /**
   * Whether a secret a person sets by name (SEC) can live here. A Node whose
   * store cannot hold one refuses the Session's request and the person's
   * preview before anyone types a value.
   */
  readonly holdsNamedSecrets: boolean;
  /** The most bytes a value may hold here; callers check before they create a record. */
  readonly maximumBytes: number;
  readonly put: (
    ref: SecretRef,
    value: Redacted.Redacted,
  ) => Effect.Effect<SecretCustody, NodeRuntimeError>;
};

export class SecretStore extends Context.Service<
  SecretStore,
  SecretStoreService
>()("@maiaos/node/secret-store/SecretStore") {}

/** The custody name of a gateway Connection's API key. */
export const gatewayKeyRef = (connectionId: string): SecretRef => ({
  id: connectionId,
  name: "gateway-key",
  scope: "connection",
});

/** The custody name of a Routine trigger's signing secret. */
export const triggerSecretRef = (triggerId: string): SecretRef => ({
  id: triggerId,
  name: "signing-secret",
  scope: "trigger",
});

/** The custody name of a GitHub Connection's App private key. */
export const githubKeyRef = (connectionId: string): SecretRef => ({
  id: connectionId,
  name: "github-app-key",
  scope: "connection",
});

/**
 * The custody name of a secret a person sets by its name (SEC). Names are
 * one list for the whole Node, so a Session that asks for a name and the
 * person who sets it meet in the same place.
 */
export const namedSecretRef = (name: string): SecretRef => ({
  id: name,
  name: "value",
  scope: "named",
});
