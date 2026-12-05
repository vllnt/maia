"use client";

import { createContext, type ReactNode, use } from "react";

import type {
  GithubAccessRead,
  GithubListRead,
  GithubQuery,
  GithubWorkspaceRead,
} from "./model";

/** What the GitHub tab reads of the Node; the live shell passes the hooks that ask it. */
export type GithubReader = {
  /** Whether Maia may read the Workspace's repository, and a call that asks the host again now. */
  readonly useAccess: (workspaceId: string) => GithubAccessRead;
  /** One list of the repository; the read starts again when the query changes. */
  readonly useList: (workspaceId: string, query: GithubQuery) => GithubListRead;
  /** The clock in milliseconds, ticking every second, for "Updated 12 s ago"; none before its first reading. */
  readonly useNow: () => number | undefined;
  /** The Project's Workspace whose repository the tab reads: its main checkout. */
  readonly useWorkspace: (projectId: string) => GithubWorkspaceRead;
};

const ReaderContext = createContext<GithubReader | undefined>(undefined);

const NO_NODE = {
  status: "failed",
  text: "This page is not connected to a Node, so it cannot read the repository.",
} as const;

const NO_READER: GithubReader = {
  useAccess: () => NO_NODE,
  useList: () => NO_NODE,
  // No Node, no list to date.
  useNow: () => 0,
  useWorkspace: () => NO_NODE,
};

/** Gives the GitHub tab its reads of the Node. */
export const GithubReaderProvider = ({
  children,
  reader,
}: {
  readonly children: ReactNode;
  readonly reader?: GithubReader;
}) => <ReaderContext value={reader}>{children}</ReaderContext>;

/** The nearest provider's reads; outside the live shell, reads that say why there is none. */
export const useGithubReader = (): GithubReader =>
  use(ReaderContext) ?? NO_READER;
