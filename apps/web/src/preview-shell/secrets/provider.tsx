"use client";

import type { ReactNode } from "react";

import { SecretReceipt } from "./receipt";
import { type SecretEntry, SecretEntryContext } from "./slot";

type Props = { readonly children: ReactNode };

/** The page's one entry, and the receipt of its last set. */
const LiveEntry = ({
  children,
  hook,
}: Props & { readonly hook: () => SecretEntry }) => {
  const entry = hook();
  return (
    <SecretEntryContext value={entry}>
      {children}
      <SecretReceipt entry={entry} />
    </SecretEntryContext>
  );
};

/**
 * Gives the views a way to set a secret. The live shell passes `hook` on
 * the Desktop's page of its own machine's Node alone (D-356); everywhere
 * else the views name the CLI command instead.
 */
export const SecretEntryProvider = ({
  children,
  hook,
}: Props & { readonly hook?: () => SecretEntry }) =>
  hook === undefined ? children : <LiveEntry hook={hook}>{children}</LiveEntry>;
