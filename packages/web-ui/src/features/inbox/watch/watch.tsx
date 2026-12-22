import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useMemo,
  useState,
} from "react";

import type { Approval } from "@maiaos/sdk";

import { useAnnounce } from "../notifications/index.js";

import { type Approvals, useApprovals } from "./use-approvals.js";

/** The `screen` of the Inbox: what the address names, and where a notification leads. */
export const INBOX_SCREEN = "inbox";

/** What the Inbox screen takes from the panel's one read of the waiting requests. */
export type Watch = Approvals & {
  /** The request a notification asked to open, until the Inbox shows it. */
  readonly requested?: Approval;
  /** Forgets `requested`: the Inbox shows it. */
  readonly settleRequest: () => void;
};

const WatchContext = createContext<undefined | Watch>(undefined);

/** Gives the Inbox screen a ready watch: `InboxWatch` builds one from a read, and a test supplies one directly. */
export const WatchProvider = ({
  children,
  value,
}: {
  readonly children: ReactNode;
  readonly value: Watch;
}) => <WatchContext value={value}>{children}</WatchContext>;

/**
 * The panel's one read of the requests that wait on a person, kept for as long
 * as the panel shows any screen. The Inbox screen takes its
 * list from here, and a request the read lists for the first time notifies the
 * person through the browser. A click on that notification calls `navigate`
 * with the Inbox and asks the Inbox to open the request.
 */
export const InboxWatch = ({
  children,
  navigate,
}: {
  readonly children: ReactNode;
  readonly navigate: (screen: string) => void;
}) => {
  const { refresh, state } = useApprovals();
  const [requested, setRequested] = useState<Approval | undefined>();
  const open = useCallback(
    (approval: Approval) => {
      setRequested(approval);
      navigate(INBOX_SCREEN);
    },
    [navigate],
  );
  useAnnounce(state.status === "ready" ? state.value.items : undefined, open);
  const settleRequest = useCallback(() => {
    setRequested(undefined);
  }, []);
  const value = useMemo(
    () => ({
      refresh,
      ...(requested === undefined ? {} : { requested }),
      settleRequest,
      state,
    }),
    [refresh, requested, settleRequest, state],
  );
  return <WatchProvider value={value}>{children}</WatchProvider>;
};

/** The panel's read of the waiting requests; a screen outside `InboxWatch` is a bug. */
export const useWatch = (): Watch => {
  const value = useContext(WatchContext);
  if (value === undefined) {
    throw new Error("Render the Inbox inside <InboxWatch>.");
  }
  return value;
};
