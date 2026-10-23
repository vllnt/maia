import { Effect, Redacted, type Scope } from "effect";
import { describe, expect, it } from "vitest";

import {
  gatewayKeyRef,
  type SecretStoreService,
} from "../secret-store/index.js";

/** Builds one empty store for a case; the scope removes whatever it created. */
export type SecretStoreHarness = Effect.Effect<
  SecretStoreService,
  never,
  Scope.Scope
>;

/** The connection ids a harness must make usable. */
export const CONTRACT_CONNECTIONS = ["connection_a", "connection_b"] as const;

const FIRST = "contract_key_0123456789";
const SECOND = "contract_other_9876543210";
const A = gatewayKeyRef(CONTRACT_CONNECTIONS[0]);
const B = gatewayKeyRef(CONTRACT_CONNECTIONS[1]);

const text = (secret: Redacted.Redacted) => Redacted.value(secret);

type Case = (store: SecretStoreService) => Effect.Effect<void, unknown>;

const cases: readonly (readonly [string, Case])[] = [
  [
    "creates a secret once and reads it back exactly",
    (store) =>
      Effect.gen(function* () {
        const custody = yield* store.put(A, Redacted.make(FIRST));
        expect({ custody, value: text(yield* store.get(A)) }).toEqual({
          custody: "stored",
          value: FIRST,
        });
      }),
  ],
  [
    "keeps the first secret when a name is written again",
    (store) =>
      Effect.gen(function* () {
        yield* store.put(A, Redacted.make(FIRST));
        const again = yield* store.put(A, Redacted.make(FIRST));
        const other = yield* store.put(A, Redacted.make(SECOND));
        expect({ again, other, value: text(yield* store.get(A)) }).toEqual({
          again: "kept",
          other: "kept",
          value: FIRST,
        });
      }),
  ],
  [
    "keeps names apart",
    (store) =>
      Effect.gen(function* () {
        yield* store.put(A, Redacted.make(FIRST));
        yield* store.put(B, Redacted.make(SECOND));
        expect([text(yield* store.get(A)), text(yield* store.get(B))]).toEqual([
          FIRST,
          SECOND,
        ]);
      }),
  ],
  [
    "fails closed on a secret never stored, with no value in the error",
    (store) =>
      Effect.gen(function* () {
        yield* store.put(B, Redacted.make(SECOND));
        const error = yield* Effect.flip(store.get(A));
        expect(error._tag).toBe("NodeRuntimeError");
        expect(JSON.stringify(error)).not.toContain(SECOND);
      }),
  ],
  [
    "round-trips a value of the largest size it accepts",
    (store) =>
      Effect.gen(function* () {
        const largest = "k".repeat(store.maximumBytes);
        yield* store.put(A, Redacted.make(largest));
        expect(text(yield* store.get(A))).toBe(largest);
      }),
  ],
  [
    "reads when the read runs, not when it is built",
    (store) =>
      Effect.gen(function* () {
        const read = store.get(A);
        yield* store.put(A, Redacted.make(FIRST));
        expect(text(yield* read)).toBe(FIRST);
      }),
  ],
  [
    "refuses a value over the largest size and stores nothing",
    (store) =>
      Effect.gen(function* () {
        const oversize = "k".repeat(store.maximumBytes + 1);
        const refused = yield* Effect.flip(
          store.put(A, Redacted.make(oversize)),
        );
        expect(refused._tag).toBe("NodeRuntimeError");
        expect(JSON.stringify(refused)).not.toContain(oversize);
        expect(yield* store.put(A, Redacted.make(FIRST))).toBe("stored");
      }),
  ],
];

/**
 * The cases every `SecretStore` implementation passes: a `put` that creates
 * and never replaces, an exact `get`, isolation between names, and errors
 * that never carry a value.
 */
export const describeSecretStoreContract = (
  name: string,
  make: SecretStoreHarness,
): void => {
  describe(`${name} SecretStore contract`, () => {
    it.each(cases)("%s", async (_title, run) => {
      await Effect.runPromise(Effect.scoped(Effect.flatMap(make, run)));
    });
  });
};
