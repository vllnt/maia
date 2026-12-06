"use client";

import { createContext, use } from "react";

/** One new account a person signs in: the CLI and the account's name. */
export type CliSignInAsk = {
  readonly executorId: string;
  readonly name: string;
};

/** What the person opens and types to finish the vendor's sign-in, from the Node's receipt. */
export type CliLogin = {
  readonly account: string;
  readonly expiresAt: string;
  readonly receiptId: string;
  readonly userCode: string;
  readonly verificationUrl: string;
};

/** Where one sign-in stands: the Node's refusal keeps its own words under `detail`. */
export type CliSignInState =
  | {
      readonly detail?: string;
      readonly status: "failed";
      readonly text: string;
    }
  | { readonly status: "done"; readonly value: CliLogin }
  | { readonly status: "idle" }
  | { readonly status: "running" };

/**
 * Signing a new account in through the Node (`connection.create` for a
 * Maia-managed account, then `connection.login.start` with a device code).
 * The vendor finishes the sign-in inside the account's own folder; the page
 * shows the code and the address alone and never sees a credential.
 */
export type CliSignIn = {
  readonly reset: () => void;
  readonly start: (ask: CliSignInAsk) => void;
  readonly state: CliSignInState;
};

/** A hook that runs one sign-in; the live shell passes the one that talks to the Node. */
export type CliSignInHook = () => CliSignIn;

/** The page's sign-in hook, or none outside the live shell. */
export const CliSignInContext = createContext<CliSignInHook | undefined>(
  undefined,
);

/** The nearest provider's hook, or none outside the live shell. */
export const useCliSignInHook = (): CliSignInHook | undefined =>
  use(CliSignInContext);
