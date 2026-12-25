import type { PortLease } from "@maiaos/protocol";
import { Deferred, Effect, type Fiber, FiberMap, type Scope } from "effect";

import type { PortProbe } from "../../port-lease/index.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";
import type { ManagedProcessExit } from "../../runtime/process/resource/contract/index.js";
import { wrapStoreRead } from "../../storage/journal/index.js";

import type { BrowserHostService } from "./host.js";

/** A running dev server: how it ends, once it does. */
export type PreviewServer = {
  readonly exit: Effect.Effect<ManagedProcessExit, NodeRuntimeError>;
};

/**
 * Where a Session's dev server comes from: the Project's confirmed dev
 * command, started on `port` in the caller's scope, which stops it.
 */
export type PreviewServers = {
  readonly start: (
    sessionId: string,
    port: number,
  ) => Effect.Effect<PreviewServer, NodeRuntimeError, Scope.Scope>;
};

/**
 * Preview servers from a source the Node builds after its browser: a
 * start waits until `ready` holds that source.
 */
export const deferredPreviewServers = <
  TSource extends { readonly startPreviewServer: PreviewServers["start"] },
>(
  ready: Deferred.Deferred<TSource>,
): PreviewServers => ({
  start: (sessionId, port) =>
    Effect.flatMap(Deferred.await(ready), (source) =>
      source.startPreviewServer(sessionId, port),
    ),
});

/** How a preview ended without a request: its server exited, or its Session ended. */
export type PreviewEnding =
  | {
      readonly code?: null | number;
      readonly kind: "browser.preview.exited";
      readonly signal?: null | string;
      readonly state: string;
    }
  | {
      readonly kind: "browser.preview.stopped";
      readonly reason: "session_ended";
    };

/** What a preview answers and its receipt keeps. */
export type PreviewView = {
  readonly leaseId: string;
  readonly port: number;
  readonly url: string;
};

/** Where a preview stands: a start, a running preview, one a stop ended, or one whose server exited by itself. */
type PreviewState = "exited" | "running" | "starting" | "stopped";

/**
 * One preview fiber's state; each change is one step, so one caller wins
 * each move out of `running`. `broke` holds why the browser host broke
 * as the preview ended, for the stop that ended it.
 */
export type PreviewRun = { broke?: NodeRuntimeError; state: PreviewState };

/** What a preview reads of a Session's port lease. */
type LeasedPorts = { readonly lease: Pick<PortLease, "leaseId" | "ports"> };

/** What the browser service gives its previews. */
export type PreviewsInput = {
  readonly host: Pick<BrowserHostService, "allowPreview">;
  /** Records how a preview's server ended by itself, or why the Node stopped it. */
  readonly onEnded: (
    sessionId: string,
    ended: PreviewEnding,
  ) => Effect.Effect<void>;
  readonly previewServers?: PreviewServers;
  readonly probe: PortProbe;
  readonly readLeases: (sessionId: string) => readonly LeasedPorts[];
};

/** The previews of one browser service, one per Session at most. */
export type Previews = PreviewsInput & {
  /** Each Session's preview fiber, from its start until its server stopped; the map closes as the browser service's scope ends. */
  readonly fibers: FiberMap.FiberMap<string>;
  /** Each port a preview holds, across Sessions, with its Session; it leaves once that server stopped. */
  readonly ports: Map<number, string>;
  /** Where each preview fiber stands. */
  readonly runs: WeakMap<Fiber.Fiber<unknown, unknown>, PreviewRun>;
  /** Holds once the browser service's scope stopped every preview. */
  readonly stopped: Deferred.Deferred<true>;
};

/**
 * The browser service's previews: its scope ends every preview fiber and
 * waits until each server stopped, then completes `stopped`. The scope
 * runs its finalizers one at a time, last added first, so `stopped`
 * holds once the map closed and not before.
 */
export const makePreviews = (
  input: PreviewsInput,
): Effect.Effect<Previews, never, Scope.Scope> =>
  Effect.gen(function* () {
    const stopped = yield* Deferred.make<true>();
    yield* Effect.addFinalizer(() => Deferred.succeed(stopped, true));
    const fibers = yield* FiberMap.make<string>();
    return { ...input, fibers, ports: new Map(), runs: new WeakMap(), stopped };
  });

export const previewFailed = (message: string) =>
  makeNodeRuntimeError("browser_preview_failed", message);

export const exitText = (exit: ManagedProcessExit): string =>
  exit.state === "exited"
    ? `exited with code ${String(exit.code)}${exit.signal === null ? "" : ` (${exit.signal})`}`
    : `ended (${exit.state})`;

/** The Session's active lease with this ID, and its first port. */
export const leasedPort = (
  previews: Previews,
  sessionId: string,
  leaseId: string,
): Effect.Effect<number, NodeRuntimeError> =>
  wrapStoreRead(() => previews.readLeases(sessionId)).pipe(
    Effect.flatMap((leases) => {
      const port = leases.find(({ lease }) => lease.leaseId === leaseId)?.lease
        .ports[0];
      return port === undefined
        ? Effect.fail(
            makeNodeRuntimeError(
              "resource_not_found",
              "The Session holds no active port lease with that ID: lease a port with port.lease.acquire, then name its leaseId.",
            ),
          )
        : Effect.succeed(port);
    }),
  );

/** The Node's preview servers, or a refusal when it runs none. */
export const serversOf = (
  previews: Previews,
): Effect.Effect<PreviewServers, NodeRuntimeError> =>
  previews.previewServers === undefined
    ? Effect.fail(previewFailed("This Node runs no dev server."))
    : Effect.succeed(previews.previewServers);

/** Refuses a leased port something already listens on, so the page the browser opens is the preview's. */
export const requireFreePort = (
  previews: Previews,
  port: number,
): Effect.Effect<void, NodeRuntimeError> =>
  Effect.flatMap(previews.probe.listening(port), (listening) =>
    listening
      ? Effect.fail(
          previewFailed(
            `Something already listens on the leased port ${String(port)}: stop it, then start the preview.`,
          ),
        )
      : Effect.void,
  );

/**
 * Holds `port` for this preview, across Sessions, until its scope closed
 * and so its server stopped; a start of another Session on that port fails.
 */
export const holdPort = (
  previews: Previews,
  sessionId: string,
  port: number,
): Effect.Effect<void, NodeRuntimeError, Scope.Scope> =>
  Effect.acquireRelease(
    Effect.suspend(() => {
      if (previews.ports.has(port))
        return Effect.fail(
          previewFailed(
            `Another Session's preview holds port ${String(port)}: stop it, or lease another port.`,
          ),
        );
      previews.ports.set(port, sessionId);
      return Effect.void;
    }),
    () => Effect.sync(() => previews.ports.delete(port)),
  );

export const stoppedBeforeStart = () =>
  previewFailed(
    "The preview stopped before it started, and the Node stopped its dev server.",
  );

export const logReady = (sessionId: string, port: number) =>
  Effect.logInfo(
    "maia.node.browser.preview_ready",
    new Map<string, unknown>([
      ["port", port],
      ["sessionId", sessionId],
    ]),
  );
