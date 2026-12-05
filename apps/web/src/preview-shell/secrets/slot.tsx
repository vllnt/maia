"use client";

import { createContext, use } from "react";

/**
 * Where a person lets a secret go, without its value: the one HTTPS origin
 * the Node may send it to, and the request header it goes in (the Node
 * uses `authorization` when the person names none).
 */
export type SecretAsk = {
  readonly header?: string;
  readonly name: string;
  readonly origin: string;
};

/** The Node's receipt of a set, which `maia secret set` prints too. */
export type SecretSet = {
  readonly delivery: "duplicate" | "new";
  readonly name: string;
  readonly receiptId: string;
};

/** Where one set stands: the Node's refusal keeps its own words under `detail`. */
export type SecretState =
  | {
      readonly detail?: string;
      readonly status: "failed";
      readonly text: string;
    }
  | { readonly status: "done"; readonly value: SecretSet }
  | { readonly status: "idle" }
  | { readonly status: "running" };

/**
 * Setting a secret through the Node on this machine (`secret.set.preview`,
 * then `secret.set.confirm`, which the Desktop confirms in its own sheet).
 * One set runs at a time; `name` is the secret the last one set or tried.
 * `set` takes the value as an argument and keeps it nowhere: no state,
 * draft or storage holds it.
 */
export type SecretEntry = {
  readonly name?: string;
  readonly reset: () => void;
  readonly set: (ask: SecretAsk, value: string) => void;
  readonly state: SecretState;
};

/** The page's one secret entry, or none where this page may not take a secret's value. */
export const SecretEntryContext = createContext<SecretEntry | undefined>(
  undefined,
);

/** The nearest provider's entry, or none where this page may not take a secret's value. */
export const useSecretEntry = (): SecretEntry | undefined =>
  use(SecretEntryContext);
