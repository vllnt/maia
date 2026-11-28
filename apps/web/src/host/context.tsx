"use client";

import {
  createContext,
  type ReactNode,
  use,
  useMemo,
  useSyncExternalStore,
} from "react";

import type { SignInState } from "@maiaos/sdk/browser/effect";

import { connectPage, type PageConnection } from "../connection";

const HostContext = createContext<PageConnection | undefined>(undefined);

const connectWindow = () => connectPage(window);

const beforeConnect = (): undefined => undefined;

const leave = () => {
  // A page keeps one connection for its whole life: there is nothing to follow.
};

const stayConnected = () => leave;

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
  return page === undefined ? (
    fallback
  ) : (
    <HostContext value={page}>{children}</HostContext>
  );
};

/** The page's connection once the page connected; none in the server render and the hydration pass. */
export const useConnectedPage = (): PageConnection | undefined =>
  useSyncExternalStore(stayConnected, connectWindow, beforeConnect);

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
  readonly page?: PageConnection;
}) => <HostContext value={page}>{children}</HostContext>;

/** The connection of the page; outside `HostProvider` is a bug. */
export const useHost = (): PageConnection => {
  const page = use(HostContext);
  if (page === undefined)
    throw new Error("Render the Maia app inside <HostProvider>.");
  return page;
};

const startingState = (): SignInState => "starting";

const notReconnecting = () => false;

/**
 * Whether the page checks its session again after a 401 (the Node may be
 * restarting): the shell shows "reconnecting" and keeps the sign-in. The
 * server render and the hydration pass read `false`.
 */
export const useReconnecting = (): boolean => {
  const { connection } = useHost();
  return useSyncExternalStore(
    connection.reconnecting.subscribe,
    connection.reconnecting.current,
    notReconnecting,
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
