"use client";

import {
  createContext,
  Fragment,
  type ReactNode,
  use,
  useCallback,
  useEffect,
  useMemo,
  useSyncExternalStore,
} from "react";

import type { SignInState } from "@maiaos/sdk/browser/effect";

import {
  CONNECTED,
  type ConnectionState,
  connectPage,
  LOCAL_SHELL_NODE,
} from "../connection";

import { hostKindOf } from "./boot";
import { type HostPage, shellPageStore } from "./shell-page";

const HostContext = createContext<HostPage | undefined>(undefined);

const isShellWindow = () => hostKindOf(window) === "shell";

/** A browser tab connects at once, with its channel to the origin's other tabs; a shell's window once its bridge loaded. */
const connectWindow = (): HostPage | undefined =>
  isShellWindow()
    ? shellPageStore.current()
    : connectPage(window, undefined, window.BroadcastChannel);

const beforeConnect = (): undefined => undefined;

const leave = () => {
  // A page keeps one connection for its whole life: there is nothing to follow.
};

const followWindow = (listener: () => void) =>
  isShellWindow() ? shellPageStore.subscribe(listener) : leave;

/**
 * The Node a page reaches. A host keys the tree below it by this, so a pick
 * of another Node mounts every read again against that Node and none keeps
 * the last Node's answers. A page not yet connected, and a browser tab, reach
 * this machine's Node: the tree a shell showed before its bridge connected
 * stays mounted once the page reaches that same Node.
 */
const nodeKeyOf = (page: HostPage | undefined) =>
  page?.nodes?.current.key ?? LOCAL_SHELL_NODE.key;

/** Tells the shell, once, that the page mounted; nothing in a browser. */
const useReportReady = (page: HostPage | undefined) => {
  useEffect(() => {
    if (page?.shell !== undefined) page.runtime.runFork(page.shell.reportReady);
  }, [page]);
};

/**
 * Gives the app the connection of its page. The server render and the
 * hydration pass show `fallback`, because they have no browser window; the
 * first client render connects the page, which starts its session once.
 */
export const HostProvider = ({
  children,
  fallback,
}: {
  readonly children: ReactNode;
  readonly fallback: ReactNode;
}) => {
  const page = useConnectedPage();
  useReportReady(page);
  return page === undefined ? (
    fallback
  ) : (
    <HostContext value={page}>
      <Fragment key={nodeKeyOf(page)}>{children}</Fragment>
    </HostContext>
  );
};

/** The page's connection once the page connected; none in the server render and the hydration pass. */
export const useConnectedPage = (): HostPage | undefined =>
  useSyncExternalStore(followWindow, connectWindow, beforeConnect);

/**
 * Gives `children` a connection the caller holds, and renders them the same
 * way without one: for a tree that sits beside `HostProvider` (the live
 * shell's) and must not mount again when the page connects. A host hook
 * below it still throws until `page` is there.
 */
export const PageHost = ({
  children,
  page,
}: {
  readonly children: ReactNode;
  readonly page?: HostPage;
}) => (
  <HostContext value={page}>
    <Fragment key={nodeKeyOf(page)}>{children}</Fragment>
  </HostContext>
);

/** The connection of the page; outside `HostProvider` is a bug. */
export const useHost = (): HostPage => {
  const page = use(HostContext);
  if (page === undefined)
    throw new Error("Render the Maia app inside <HostProvider>.");
  return page;
};

const startingState = (): SignInState => "starting";

const connectedState = (): ConnectionState => CONNECTED;

/**
 * How the page's link to its Node stands (`ConnectionState`): connected,
 * reconnecting after failed tries, offline, or signed out by the Node. The
 * server render and the hydration pass read connected.
 */
export const useConnectionState = (): ConnectionState => {
  const { connection } = useHost();
  return useSyncExternalStore(
    connection.state.subscribe,
    connection.state.current,
    connectedState,
  );
};

/** Retry now: runs the connection's `retryNow`, which ends every wait so each path tries the Node at once. */
export const useRetryNow = (): (() => void) => {
  const { connection, runtime } = useHost();
  return useCallback(() => {
    runtime.runFork(connection.retryNow);
  }, [connection, runtime]);
};

const signedOutConfirmed = () => false;

/**
 * True when the Node did not confirm it ended the session of this tab's last
 * sign-out: the bar says so. The server render and the hydration pass read
 * `false`.
 */
export const useUnconfirmedSignOut = (): boolean => {
  const { connection } = useHost();
  return useSyncExternalStore(
    connection.unconfirmedSignOut.subscribe,
    connection.unconfirmedSignOut.current,
    signedOutConfirmed,
  );
};

/** The page's sign-in state. The server render and the hydration pass read `starting`. */
export const useSignInState = (): SignInState => {
  const { connection } = useHost();
  return useSyncExternalStore(
    connection.status.subscribe,
    connection.status.current,
    startingState,
  );
};

/** What a person does about the session: the programs run in the page's runtime. */
export type SessionActions = {
  readonly signInWithPaste: (pasted: string) => void;
  readonly signOut: () => void;
};

export const useSessionActions = (): SessionActions => {
  const { connection, runtime } = useHost();
  return useMemo(
    () => ({
      signInWithPaste: (pasted) => {
        runtime.runFork(connection.signInWithPaste(pasted));
      },
      signOut: () => {
        runtime.runFork(connection.signOut);
      },
    }),
    [connection, runtime],
  );
};
