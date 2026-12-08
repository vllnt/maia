"use client";

import { createContext, type ReactNode, use } from "react";

import type { PageRead, PagesRead } from "./model";

/** What the Page tab reads of the Node; the live shell passes the hooks that ask it. */
export type PageReader = {
  /** The clock in milliseconds, for "3 min ago"; none before its first reading. */
  readonly useNow: () => number | undefined;
  /** One page, the Home when `pageId` is absent, and its latest revisions, read again while the tab shows. */
  readonly usePage: (projectId: string, pageId?: string) => PageRead;
  /** The Project's pages, read again while the tab shows. */
  readonly usePages: (projectId: string) => PagesRead;
};

const ReaderContext = createContext<PageReader | undefined>(undefined);

const NO_READER: PageReader = {
  // No Node, no page to date.
  useNow: () => 0,
  usePage: () => ({
    status: "failed",
    text: "This page is not connected to a Node, so it cannot read the Project's page.",
  }),
  usePages: () => ({ status: "loading" }),
};

/** Gives the Page tab its reads of the Node. */
export const PageReaderProvider = ({
  children,
  reader,
}: {
  readonly children: ReactNode;
  readonly reader?: PageReader;
}) => <ReaderContext value={reader}>{children}</ReaderContext>;

/** The nearest provider's reads; outside the live shell, a read that says why there is none. */
export const usePageReader = (): PageReader => use(ReaderContext) ?? NO_READER;
