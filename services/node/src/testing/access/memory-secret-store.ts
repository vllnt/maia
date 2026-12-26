import { Effect, Redacted } from "effect";

import { makeNodeRuntimeError } from "../../runtime/errors/index.js";
import type {
  SecretRef,
  SecretStoreService,
} from "../../secret-store/index.js";

const MEMORY_MAXIMUM_BYTES = 4096;

const keyOf = (ref: SecretRef): string =>
  JSON.stringify([ref.scope, ref.id, ref.name]);

/**
 * Secrets held for the life of the value: the fake every other layer's tests
 * share. Each effect reads or writes when it runs, and a value over the limit
 * fails before the store holds it.
 */
export const makeMemorySecretStore = (): SecretStoreService => {
  const held = new Map<string, Redacted.Redacted>();
  return {
    get: (ref) =>
      Effect.suspend(() => Effect.fromNullishOr(held.get(keyOf(ref)))).pipe(
        Effect.mapError(() =>
          makeNodeRuntimeError("storage_failed", "The secret is not stored."),
        ),
      ),
    holdsNamedSecrets: true,
    maximumBytes: MEMORY_MAXIMUM_BYTES,
    put: (ref, value) =>
      Effect.suspend(() => {
        if (Buffer.byteLength(Redacted.value(value)) > MEMORY_MAXIMUM_BYTES)
          return Effect.fail(
            makeNodeRuntimeError(
              "configuration_invalid",
              "The secret is over the memory store's limit.",
            ),
          );
        const key = keyOf(ref);
        if (held.has(key)) return Effect.succeed("kept" as const);
        held.set(key, value);
        return Effect.succeed("stored" as const);
      }),
  };
};
