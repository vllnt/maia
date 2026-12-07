"use client";

import { createContext, type ReactNode, useContext } from "react";

import type { Route } from "./routes";
import type { ShellSource } from "./source";

import type { PreviewData } from "..";

/**
 * Unsent text per conversation, keyed by the conversation's key, kept
 * beyond the view's life (`conversation/drafts.ts` builds one).
 */
export type DraftStore = {
  /** The saved draft of a conversation; empty when it has none. */
  readonly read: (key: string) => string;
  /** Saves a draft; an empty one clears the entry. */
  readonly write: (key: string, value: string) => void;
};

/**
 * What the frame shares with the pages it holds: the open Workspace's data
 * with the local mock changes, the route the URL names, and the frame's
 * actions a page may call (send a message, open the launcher, show the
 * right panel).
 */
export type PreviewStore = {
  /** Reads what a Session takes and the files a person picks; absent where no message can carry files. */
  readonly attachments?: ShellSource["attachments"];
  /** Pauses and resumes a route's Session; absent where nothing can. */
  readonly control?: ShellSource["control"];
  readonly data: PreviewData;
  /** Unsent text per conversation, kept while the page stays open. */
  readonly drafts: DraftStore;
  readonly openLauncher: (mode?: "all" | "pick-project") => void;
  /** Whether the right panel shows, for a page's own "show panel" button. */
  readonly panelOpen: boolean;
  /** Removes, sends now or edits a queued message on `route`; absent where nothing can. */
  readonly queue?: ShellSource["queue"];
  /** Reads the Node again now, for a Retry after a read that failed; absent with no Node. */
  readonly reload?: () => void;
  readonly route?: Route;
  /**
   * Sends a person's message on `route`; a started Session replaces an empty
   * one in the URL. `options.start` carries the picker's Sessions to a new one.
   */
  readonly send: (
    route: Route,
    text: string,
    options?: Parameters<ShellSource["send"]>[2],
  ) => void;
  /** Stops the running turn of the conversation on `route`; absent where nothing can stop it. */
  readonly stop?: ShellSource["stop"];
  readonly togglePanel: () => void;
  /** Opens or closes the focused Session's details in its dock or phone sheet. */
  readonly toggleSession: () => void;
};

const StoreContext = createContext<PreviewStore | undefined>(undefined);

export const PreviewStoreProvider = ({
  children,
  store,
}: {
  readonly children: ReactNode;
  readonly store: PreviewStore;
}) => <StoreContext value={store}>{children}</StoreContext>;

/** The frame's read of the Node again, for a view that sits in the frame or alone; none outside it. */
export const useFrameReload = (): (() => void) | undefined =>
  useContext(StoreContext)?.reload;

/** The frame's data, for a part that also draws alone (a row in a test); none outside the frame. */
export const useFrameData = (): PreviewStore["data"] | undefined =>
  useContext(StoreContext)?.data;

/** The frame's store; a page outside the frame is a wiring mistake. */
export const usePreviewStore = (): PreviewStore => {
  const store = useContext(StoreContext);
  if (store === undefined)
    throw new Error("usePreviewStore needs the /preview frame around it.");
  return store;
};
