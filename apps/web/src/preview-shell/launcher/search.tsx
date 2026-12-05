"use client";

import { createContext, type ReactNode, use } from "react";

import type { MessageHit, SilentNode } from "./messages";

/** What the launcher shows of the search over what Sessions say, on the page's Node and the host's others, for the words it sent. */
export type SessionSearch =
  | {
      readonly hits: readonly MessageHit[];
      /** The host's other Nodes the search could not read. */
      readonly silent: readonly SilentNode[];
      readonly status: "ready";
    }
  | { readonly status: "failed"; readonly text: string }
  | { readonly status: "idle" }
  | { readonly status: "loading" };

/** Searches the Sessions of the Projects named for the words the launcher sends, or for none (`undefined`); the live shell passes the one that asks the Node. */
type SessionSearcher = (
  text: string | undefined,
  projectIds: readonly string[],
) => SessionSearch;

const Context = createContext<SessionSearcher | undefined>(undefined);

const IDLE: SessionSearch = { status: "idle" };
const useNoSearch: SessionSearcher = () => IDLE;

/** Gives the launcher its search of the Node. */
export const SessionSearchProvider = ({
  children,
  searcher,
}: {
  readonly children: ReactNode;
  readonly searcher?: SessionSearcher;
}) => <Context value={searcher}>{children}</Context>;

/** The nearest provider's search; outside the live shell, one that finds nothing. */
export const useSessionSearch = (
  text: string | undefined,
  projectIds: readonly string[],
): SessionSearch => (use(Context) ?? useNoSearch)(text, projectIds);
