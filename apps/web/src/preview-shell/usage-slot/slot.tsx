"use client";

import { createContext, type ReactNode, use } from "react";

/** The level a usage view covers, by the ids the page's route names. */
export type UsageLevel =
  | { readonly agentId: string; readonly kind: "agent" }
  | { readonly kind: "project"; readonly projectId: string }
  | { readonly kind: "session"; readonly sessionId: string }
  | { readonly kind: "workspace"; readonly workspaceId: string };

/** Renders the usage of a level. */
type UsageView = (level: UsageLevel) => ReactNode;

const UsageViewContext = createContext<undefined | UsageView>(undefined);

/**
 * Gives the shell its usage view: the live shell passes the view that reads
 * the Node, so the pages hold a slot and never a read of their own.
 */
export const UsageViewProvider = ({
  children,
  view,
}: {
  readonly children: ReactNode;
  readonly view: UsageView;
}) => <UsageViewContext value={view}>{children}</UsageViewContext>;

/** The usage of one level; a page outside the live shell reads no Node and shows none. */
export const UsageOf = ({ level }: { readonly level: UsageLevel }) => {
  const view = use(UsageViewContext);
  return view === undefined ? null : view(level);
};
