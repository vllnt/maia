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

/** The parts of the browser window the connection touches. */
export type BrowserPage = {
  readonly history: Pick<History, "replaceState" | "state">;
  readonly location: SignInPlatform["location"];
  readonly sessionStorage: SessionStorage;
};

/** The one runtime of a page: every program of the page runs in it, over its one connection. */
export type PageRuntime = ManagedRuntime.ManagedRuntime<Connection, never>;

/** A page's connection and the runtime that runs its programs. */
export type PageConnection = {
  readonly connection: ConnectionService;
  readonly runtime: PageRuntime;
};

/** The origin's session storage, or none where the browser blocks it. */
const storageOf = (page: BrowserPage): SessionStorage | undefined => {
  try {
    return page.sessionStorage;
  } catch {
    return;
  }
};

const platformOf = (
  page: BrowserPage,
  fetch: typeof globalThis.fetch | undefined,
): SignInPlatform => {
  const storage = storageOf(page);
  return {
    ...(fetch === undefined ? {} : { fetch }),
    location: page.location,
    replaceAddress: (address) => {
      page.history.replaceState(page.history.state, "", address);
    },
    ...(storage === undefined ? {} : { storage }),
  };
};

const pages = new WeakMap<BrowserPage, PageConnection>();

/**
 * The connection of a page, made on first use, and its session started once
 * with it, outside any component: a component that mounts twice (React's
 * strict mode does in development) must not redeem the one-time sign-in code
 * a second time. A page uses the platform's `fetch`; a test passes its own.
 */
export const connectPage = (
  page: BrowserPage,
  fetch?: typeof globalThis.fetch,
): PageConnection => {
  const held = pages.get(page);
  if (held !== undefined) return held;
  const connection = makeConnection(platformOf(page, fetch));
  const runtime = ManagedRuntime.make(Layer.succeed(Connection, connection));
  const connected = { connection, runtime };
  pages.set(page, connected);
  runtime.runFork(connection.start);
  return connected;
};
