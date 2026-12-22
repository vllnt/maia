"use client";

import { createContext, type ReactNode, use } from "react";

import type { ChangeFlow } from "../../node-flow";
import type { ReviewRead } from "../../review";
import type { SessionTabReading } from "../model";

/** What the Session tab shows of one Session: under way, failed with the words to show, or read. */
export type SessionTabRead = ReviewRead<SessionTabReading> & {
  readonly copyPath?: {
    readonly feedback?: string;
    readonly run: (path: string) => void;
    readonly running: boolean;
  };
  readonly openEditor?: true;
  /** Stops one running background job by its id: preview, confirmation, receipt. */
  readonly stopJob?: ChangeFlow<string>;
};

type Reader = (sessionId: string) => SessionTabRead;

const ReaderContext = createContext<Reader | undefined>(undefined);

const NO_NODE = {
  status: "failed",
  text: "This page is not connected to a Node, so it cannot read the Session.",
} as const;

/** Gives the Session tab its read of the Node; the live shell passes the one that asks it. */
export const SessionTabReaderProvider = (props: {
  readonly children: ReactNode;
  readonly reader?: Reader;
}) => <ReaderContext value={props.reader}>{props.children}</ReaderContext>;

/** The nearest provider's read of one Session; outside the live shell, why there is none. */
export const useSessionTabRead = (sessionId: string): SessionTabRead =>
  use(ReaderContext)?.(sessionId) ?? NO_NODE;
