"use client";

import { createContext, type ReactNode, use } from "react";

/** What a person does about this browser's sign-in from the Account page. */
export type AccountActions = {
  /** Keeps the sign-in on this device, or in this tab alone. */
  readonly remember: (on: boolean) => void;
  /** Signs this device out: a browser ends its session at the Node, a paired app forgets its pairing; the page then shows the sign-in. */
  readonly signOut: () => void;
};

const Context = createContext<AccountActions | undefined>(undefined);

/** Gives the Account page the live shell's actions; outside it, none. */
export const AccountActionsProvider = ({
  actions,
  children,
}: {
  readonly actions?: AccountActions;
  readonly children: ReactNode;
}) => <Context value={actions}>{children}</Context>;

/** The nearest provider's actions; none outside the live shell, or before the page connected. */
export const useAccountActions = (): AccountActions | undefined => use(Context);

/** What the page says when it has no connection to act through. */
export const NOT_CONNECTED =
  "This page is not connected to a Node, so nothing changed.";
