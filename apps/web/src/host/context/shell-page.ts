import { Effect, Fiber, Option, Stream, SubscriptionRef } from "effect";

import {
  LOCAL_SHELL_NODE,
  makeNodeSwitch,
  type NodeSwitch,
  type PageConnection,
  type ShellBridge,
} from "../../connection";
import {
  bridgeKindOf,
  capabilitiesAtBoot,
  makeBoot,
  shellLifecycleOf,
} from "../boot";
import { makeShellUpdate, shellUpdateCallsOf } from "../update";

import {
  choicesOf,
  chromeOf,
  followActive,
  type HostPage,
  localPageOf,
  nodeIdleOf,
  ownPartsOf,
  pageOf,
  pairingOf,
  remoteConnectionOf,
  type ShellParts,
  signedInWhileReady,
} from "./page-parts";

export type { HostPage, NodeChoice, ShellParts } from "./page-parts";

/**
 * Whether each shell's registry projection carries `board.task.update`. The
 * page reads the registry's answer here because the registry itself would
 * add its whole descriptor graph to the export; `shell-page.test.ts` holds
 * this table to the registry, so a projection that changes fails there.
 */
const TASK_UPDATE_PROJECTED: Readonly<
  Record<ShellBridge["projection"], boolean>
> = { desktop: true, mobile: false };

/**
 * One page per Node over the shell's bridge: the local Node's page holds
 * `local`, every other Node's page its own connection and runtime. Every
 * page shares the shell's parts; a paired Node's sign-out forgets it.
 */
const shellPagesOf = (
  bridge: ShellBridge,
  shell: ShellParts,
  local: PageConnection,
): NodeSwitch<HostPage> => {
  const choiceOf = choicesOf(bridge, shell, local);
  const nodes: NodeSwitch<HostPage> = makeNodeSwitch(
    LOCAL_SHELL_NODE,
    (entry) => {
      const own = entry.key === LOCAL_SHELL_NODE.key;
      const pairing = shell.capabilities.pairing
        ? pairingOf(bridge, shell.boot, nodes)(entry)
        : undefined;
      const page = own
        ? local
        : pageOf(remoteConnectionOf(bridge, entry, pairing?.unpair));
      return {
        ...page,
        nodes: choiceOf(nodes, entry, pairing),
        ...(own ? ownPartsOf(bridge, shell) : {}),
        shell,
        ...(TASK_UPDATE_PROJECTED[bridge.projection]
          ? {}
          : { taskUpdates: false as const }),
      };
    },
  );
  return nodes;
};

/** Runs a page's programs for the window's life over the local Node's runtime. */
const runAll = (
  local: PageConnection,
  programs: readonly Effect.Effect<unknown>[],
) => local.runtime.runFork(Effect.all(programs, { concurrency: "unbounded" }));

/**
 * The pages of a window a shell hosts, one per Node: it asks the shell once
 * what it offers, then runs the boot screen's program for the window's
 * life over the local Node's connection, which reaches the Node through the
 * shell's bridge. The window opens on the local Node; picking another
 * makes that Node's page over the same bridge, with its own runtime.
 */
export const makeShellPage = (
  bridge: ShellBridge,
): Effect.Effect<NodeSwitch<HostPage>> =>
  Effect.gen(function* () {
    const capabilities = yield* capabilitiesAtBoot(bridge.command);
    const lifecycle = shellLifecycleOf(bridge.command);
    const boot = yield* makeBoot(lifecycle);
    const reportReady = yield* Effect.cached(Effect.ignore(lifecycle.ready));
    const local = localPageOf(bridge, capabilities, boot);
    const update = yield* makeShellUpdate(
      shellUpdateCallsOf(bridge.command),
      nodeIdleOf(local.connection),
    );
    const nodes = shellPagesOf(
      bridge,
      { ...chromeOf(bridge), boot, capabilities, reportReady, update },
      local,
    );
    runAll(local, [
      boot.run,
      signedInWhileReady(boot, local.connection.status),
      update.follow,
      capabilities.pairing ? followActive(bridge, boot, nodes) : Effect.void,
    ]);
    return nodes;
  });

/** The shell's page of this window, which React reads through `useSyncExternalStore`. */
export type ShellPageStore = {
  /** None until the bridge loaded and the shell answered what it offers; then the current Node's page. */
  current(): HostPage | undefined;
  /** Starts making the pages at the first listener; tells each listener once they exist and at each pick of a Node. */
  readonly subscribe: (listener: () => void) => () => void;
};

type Pages = NodeSwitch<HostPage>;

const showIn =
  (pages: SubscriptionRef.SubscriptionRef<Option.Option<Pages>>) =>
  (ready: Pages) =>
    SubscriptionRef.set(pages, Option.some(ready));

/** Until interrupted, tells `listener` at each pick of a Node. */
const followPicks = (nodes: Pages, listener: () => void) =>
  Effect.acquireRelease(
    Effect.sync(() => nodes.subscribe(listener)),
    (leave) => Effect.sync(leave),
  ).pipe(Effect.andThen(Effect.never), Effect.scoped);

/** Tells `listener` once the pages exist, then at each pick of a Node. */
const followPages = (
  pages: SubscriptionRef.SubscriptionRef<Option.Option<Pages>>,
  listener: () => void,
) =>
  Stream.runForEach(SubscriptionRef.changes(pages), (ready) =>
    Effect.sync(listener).pipe(
      Effect.andThen(
        Option.isSome(ready) ? followPicks(ready.value, listener) : Effect.void,
      ),
    ),
  );

/** A store that makes the shell's pages once, over the bridge `load` gives. */
export const makeShellPageStore = (
  load: Effect.Effect<ShellBridge>,
): ShellPageStore => {
  const made = Effect.runSync(
    Effect.cached(load.pipe(Effect.flatMap(makeShellPage))),
  );
  const pages = Effect.runSync(SubscriptionRef.make(Option.none<Pages>()));
  const started = Effect.runSync(
    Effect.cached(Effect.forkDetach(made.pipe(Effect.flatMap(showIn(pages))))),
  );
  return {
    current: () => {
      const nodes = Option.getOrUndefined(
        Effect.runSync(SubscriptionRef.get(pages)),
      );
      return nodes?.pageOf(nodes.current());
    },
    subscribe: (listener) => {
      Effect.runSync(started);
      const fiber = Effect.runFork(followPages(pages, listener));
      return () => {
        Effect.runFork(Fiber.interrupt(fiber));
      };
    },
  };
};

/**
 * The adapter over the shell's own API, the one the window's mark names,
 * loaded when a shell's window needs it and never in a browser.
 */
const loadBridge = Effect.suspend(() =>
  bridgeKindOf(window) === "message"
    ? Effect.promise(() => import("./message-bridge")).pipe(
        Effect.map(({ messageBridgeOf }) => messageBridgeOf(window)),
      )
    : Effect.promise(() => import("./shell-bridge")).pipe(
        Effect.map(({ shellBridge }) => shellBridge),
      ),
);

/** This window's shell page; nothing loads until a shell-marked window subscribes. */
export const shellPageStore: ShellPageStore = makeShellPageStore(loadBridge);
