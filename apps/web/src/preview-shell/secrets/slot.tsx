"use client";

import { createContext, type ReactNode, use } from "react";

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
 * `set` takes the value as an argument and keeps it nowhere: no state,
 * draft or storage holds it.
 */
export type SecretEntry = {
  readonly reset: () => void;
  readonly set: (ask: SecretAsk, value: string) => void;
  readonly state: SecretState;
};

const Context = createContext<(() => SecretEntry) | undefined>(undefined);

/**
 * Gives the views a way to set a secret. The live shell passes `hook` on
 * the Desktop's page of its own machine's Node alone (D-356); everywhere
 * else the views name the CLI command instead.
 */
export const SecretEntryProvider = ({
  children,
  hook,
}: {
  readonly children: ReactNode;
  readonly hook?: () => SecretEntry;
}) => <Context value={hook}>{children}</Context>;

/** The nearest provider's hook, or none where this page may not take a secret's value. */
export const useSecretEntryHook = (): (() => SecretEntry) | undefined =>
  use(Context);
