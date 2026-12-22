"use client";

import { createContext, type ReactNode, use } from "react";

import type {
  HistoryRead,
  PageRead,
  PagesRead,
  PageWriter,
  PageWriteState,
} from "./model";

/** What the Home tab reads of the Node and changes through it; the live shell passes the hooks that ask it. */
export type PageReader = {
  /** A page's revisions before `beforeRevision`: the History drawer's next chunk. */
  readonly useHistory: (
    projectId: string,
    pageId: string,
    beforeRevision: string,
  ) => HistoryRead;
  /** The clock in milliseconds, for "3 min ago"; none before its first reading. */
  readonly useNow: () => number | undefined;
  /** One page, the Home when `pageId` is absent, and its latest revisions, read again while the tab shows. */
  readonly usePage: (projectId: string, pageId?: string) => PageRead;
  /** The Project's pages, archived ones too, read again while the tab shows. */
  readonly usePages: (projectId: string) => PagesRead;
  /** A person's changes to the Project's pages. */
  readonly useWriter: (projectId: string) => PageWriter;
};

const ReaderContext = createContext<PageReader | undefined>(undefined);

const IDLE: PageWriteState = { status: "idle" };

/** A writer for a page with no Node: it offers no change, so the tab shows none. */
const READ_ONLY: PageWriter = {
  offered: false,
  reset: () => {
    // No Node: nothing to forget.
  },
  run: () => {
    // No Node: the tab offers no change to run.
  },
  state: IDLE,
};

const NO_NODE =
  "This page is not connected to a Node, so it cannot read the Project's page.";

const NO_READER: PageReader = {
  useHistory: () => ({ status: "failed", text: NO_NODE }),
  // No Node, no page to date.
  useNow: () => 0,
  usePage: () => ({ status: "failed", text: NO_NODE }),
  usePages: () => ({ status: "loading" }),
  useWriter: () => READ_ONLY,
};

/** Gives the Home tab its reads and changes of the Node. */
export const PageReaderProvider = ({
  children,
  reader,
}: {
  readonly children: ReactNode;
  readonly reader?: PageReader;
}) => <ReaderContext value={reader}>{children}</ReaderContext>;

/** The nearest provider's reads; outside the live shell, a read that says why there is none. */
export const usePageReader = (): PageReader => use(ReaderContext) ?? NO_READER;
