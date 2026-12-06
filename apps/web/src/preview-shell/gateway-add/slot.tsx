"use client";

import { createContext, use } from "react";

/**
 * One gateway account a person adds: its name, its base URL and the Node
 * variable that holds its key, or no variable where the page takes the key
 * itself, which then goes beside the ask and never in it.
 */
export type GatewayAsk = {
  readonly apiKeyEnv?: string;
  readonly baseUrl: string;
  readonly name: string;
};

/** Where one add stands: the receipt's words once the Node stored it, or its refusal. */
export type GatewayAddState =
  | {
      readonly detail?: string;
      readonly status: "failed";
      readonly text: string;
    }
  | { readonly status: "done"; readonly value: string }
  | { readonly status: "idle" }
  | { readonly status: "running" };

/**
 * Adding a gateway through `connection.gateway.create`: by its key's
 * variable, or, where `takesKey` says the page may take a key (the Desktop's
 * page of its own machine's Node, D-356), by the key itself. `apiKey` is an
 * argument alone: the flow keeps it in no state.
 */
export type GatewayAdd = {
  readonly add: (ask: GatewayAsk, apiKey?: string) => void;
  readonly reset: () => void;
  readonly state: GatewayAddState;
  readonly takesKey?: true;
};

/** A hook that adds one gateway; the live shell passes the one that talks to the Node. */
export type GatewayAddHook = () => GatewayAdd;

/** The page's add-a-gateway hook, or none outside the live shell. */
export const GatewayAddContext = createContext<GatewayAddHook | undefined>(
  undefined,
);

/** The nearest provider's hook, or none outside the live shell. */
export const useGatewayAddHook = (): GatewayAddHook | undefined =>
  use(GatewayAddContext);
