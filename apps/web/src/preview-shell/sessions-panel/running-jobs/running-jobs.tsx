"use client";

import { createContext, type ReactNode, use } from "react";

/** Reads the count of background jobs one Session runs; given no Session, it reads nothing. */
type Reader = (sessionId: string | undefined) => number | undefined;

const ReaderContext = createContext<Reader | undefined>(undefined);

/** Gives the Session rows their count of running background jobs; the live shell passes the one that asks the Node. */
export const RunningJobsReaderProvider = (props: {
  readonly children: ReactNode;
  readonly reader?: Reader;
}) => <ReaderContext value={props.reader}>{props.children}</ReaderContext>;

/**
 * The count of background jobs the Session runs, while a row shows it working;
 * nothing for a row that passes no Session or outside the live shell.
 */
export const useRunningJobs = (sessionId: string | undefined) =>
  use(ReaderContext)?.(sessionId);
