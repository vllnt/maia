import { isLoopbackGatewayBaseUrl } from "@maiaos/protocol";
import type {
  SessionStorage,
  SignInPlatform,
} from "@maiaos/sdk/browser/effect";
import { Layer, ManagedRuntime } from "effect";

import {
  Connection,
  type ConnectionService,
  makeConnection,
} from "./connection";
import { type OpenTabChannel, peerTabsOf } from "./peers";
import { recheckSession } from "./recheck";
import { rememberingStorage, setRemembered } from "./remember";

/** The parts of the browser window the connection touches. */
export type BrowserPage = {
  readonly history: Pick<History, "replaceState" | "state">;
  /** The origin's local storage, where a remembered sign-in lives; absent in tests that need none. */
  readonly localStorage?: SessionStorage;
  readonly location: SignInPlatform["location"];
  readonly sessionStorage: SessionStorage;
};

/** The one runtime of a page: every program of the page runs in it, over its one connection. */
export type PageRuntime = ManagedRuntime.ManagedRuntime<Connection, never>;

/** A page's connection and the runtime that runs its programs. */
export type PageConnection = {
  readonly connection: ConnectionService;
  /** The browser tab reaches the Node on its own loopback (`localhost`, `127.0.0.0/8`, `[::1]`). */
  readonly loopback?: true;
  readonly runtime: PageRuntime;
};

/** One of the page's storages, or none where the browser blocks it. */
const reachable = (
  read: () => SessionStorage | undefined,
): SessionStorage | undefined => {
  try {
    return read();
  } catch {
    return;
  }
};

/** Where the page keeps its half of the sign-in: in the tab unless the person turned remembering on. */
const storageOf = (page: BrowserPage): SessionStorage =>
  rememberingStorage(
    reachable(() => page.sessionStorage),
    reachable(() => page.localStorage),
  );

const platformOf = (
  page: BrowserPage,
  fetch: typeof globalThis.fetch | undefined,
): SignInPlatform => {
  return {
    ...(fetch === undefined ? {} : { fetch }),
    location: page.location,
    replaceAddress: (address) => {
      page.history.replaceState(page.history.state, "", address);
    },
    storage: storageOf(page),
  };
};

/**
 * Keeps this page's sign-in on this device, or in this tab alone
 * (`setRemembered`). Nothing changes where the browser blocks local storage.
 */
export const rememberOnPage = (page: BrowserPage, on: boolean): void => {
  const local = reachable(() => page.localStorage);
  if (local === undefined) return;
  const session = reachable(() => page.sessionStorage);
  setRemembered(on, { local, ...(session === undefined ? {} : { session }) });
};

const pages = new WeakMap<BrowserPage, PageConnection>();

/**
 * The connection of a page, made on first use, and its session started once
 * with it, outside any component: a component that mounts twice (React's
 * strict mode does in development) must not redeem the one-time sign-in code
 * a second time. A page uses the platform's `fetch`; a test passes its own.
 * A sign-out signs out the origin's other tabs over `openTabChannel`, the
 * window's `BroadcastChannel`; without it a sign-out stays in this tab.
 */
export const connectPage = (
  page: BrowserPage,
  fetch?: typeof globalThis.fetch,
  openTabChannel?: OpenTabChannel,
): PageConnection => {
  const held = pages.get(page);
  if (held !== undefined) return held;
  const connection = makeConnection(platformOf(page, fetch), recheckSession, {
    peers: peerTabsOf(openTabChannel),
  });
  const runtime = ManagedRuntime.make(Layer.succeed(Connection, connection));
  const connected: PageConnection = {
    connection,
    ...(isLoopbackGatewayBaseUrl(page.location.origin)
      ? { loopback: true }
      : {}),
    runtime,
  };
  pages.set(page, connected);
  runtime.runFork(connection.start);
  return connected;
};
