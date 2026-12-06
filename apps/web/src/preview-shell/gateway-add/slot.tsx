"use client";

import { createContext, use } from "react";

/** One gateway account a person adds: its name, its base URL and the Node variable that holds its key. */
export type GatewayAsk = {
  readonly apiKeyEnv: string;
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
 * Adding a gateway account through the Node (`connection.gateway.create`)
 * by naming the Node's environment variable that holds its key: the page
 * never takes the key itself (D-356).
 */
export type GatewayAdd = {
  readonly add: (ask: GatewayAsk) => void;
  readonly reset: () => void;
  readonly state: GatewayAddState;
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
