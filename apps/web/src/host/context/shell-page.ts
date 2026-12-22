import { MaiaClientError } from "@maiaos/sdk";
import type { SignInStatus } from "@maiaos/sdk/browser/effect";
import {
  bindShellMenu,
  listShellNodes,
  pickShellFolder,
  selectShellNode,
  setShellBadge,
  type ShellCapabilities,
  type ShellMenus,
  unpairShellNode,
} from "@maiaos/sdk/shell";
import {
  Effect,
  Fiber,
  Layer,
  ManagedRuntime,
  Option,
  Stream,
  SubscriptionRef,
} from "effect";

import {
  Connection,
  type ConnectionService,
  type Fault,
  faultOf,
  LOCAL_SHELL_NODE,
  makeNodeSwitch,
  makeShellConnection,
  type NodeEntry,
  type NodeSwitch,
  type PageConnection,
  pairedEntryOf,
  readNode,
  type ShellBridge,
  shellNodesOf,
  type WriteFailure,
} from "../../connection";
import {
  type Boot,
  bridgeKindOf,
  capabilitiesAtBoot,
  makeBoot,
  type PairInput,
  shellLifecycleOf,
} from "../boot";
import {
  makeShellUpdate,
  type ShellUpdate,
  shellUpdateCallsOf,
} from "../update";

/** What a page a shell hosts has beside its connection: the boot screen's program and what the shell offers. */
export type ShellParts = {
  /**
   * Shows `menus` in the shell's native menu bar and runs a picked item's
   * command id through `run`; a later bind replaces both. A shell without a
   * menu bar keeps its own.
   */
  readonly bindMenu: (
    menus: ShellMenus,
    run: (id: string) => void,
  ) => Effect.Effect<void>;
  readonly boot: Boot;
  /** Read once, when the page connected. */
  readonly capabilities: ShellCapabilities;
  /** Tells the shell the page mounted: the first run reports, every later run does nothing. */
  readonly reportReady: Effect.Effect<void>;
  /** Shows the number of items that need the person on the app icon; a shell without a badge shows nothing. */
  readonly setBadge: (count: number) => Effect.Effect<void>;
  /** The update card's program, which runs for the window's life. */
  readonly update: ShellUpdate;
};

/**
 * What a host that reaches more than one Node offers: the Node this page's
 * connection reaches, every Node the host lists, and the pick of another.
 * Picking one gives the page that Node's connection. Nothing here names a
 * transport: the host's `open` reads a Node's route, and nothing else does.
 */
export type NodeChoice = {
  readonly current: NodeEntry;
  /** Read through the Node that lists them, whichever Node the page shows. */
  readonly list: Effect.Effect<readonly NodeEntry[], Fault>;
  /**
   * Where the host pairs: pairing another Node by a one-time code, which
   * opens on it once paired, and forgetting the current Node's pairing.
   */
  readonly pairing?: {
    readonly pair: (input: PairInput) => Effect.Effect<void, MaiaClientError>;
    readonly unpair: Effect.Effect<void>;
  };
  /** Runs `program` (a read or a write) on `entry`'s Node over that Node's own connection, whichever Node the page shows. */
  readonly runOn: <TValue, TError>(
    entry: NodeEntry,
    program: Effect.Effect<TValue, TError, Connection>,
  ) => Effect.Effect<TValue, TError>;
  readonly select: (entry: NodeEntry) => void;
};

/** A page's connection, with the shell's parts where a shell hosts it. */
export type HostPage = PageConnection & {
  /** Present where the host reaches more than one Node. */
  readonly nodes?: NodeChoice;
  /** The shell holds the operator credential for this machine's Node. */
  readonly ownNode?: true;
  /**
   * The host's folder chooser, on the page of the Node on the host's own
   * machine alone: a folder chosen here means nothing to another machine's
   * Node. `None` is a cancel.
   */
  readonly pickFolder?: Effect.Effect<Option.Option<string>, WriteFailure>;
  /**
   * A person may type a secret's value here (D-356): on the page of the
   * Node on the host's own machine, in a shell that hides the value in its
   * own confirmation. Every other page names the CLI command instead.
   */
  readonly secretEntry?: true;
  readonly shell?: ShellParts;
  /**
   * False where the shell's registry projection leaves out
   * `board.task.update` (a task's text, priority or Accept). Absent: the
   * browser, which sends it, and a shell that projects it.
   */
  readonly taskUpdates?: false;
};

/** The shell's folder chooser as a page program; a refusal in words. */
const folderChooserOf = (
  bridge: ShellBridge,
): Effect.Effect<Option.Option<string>, WriteFailure> =>
  Effect.tryPromise({
    catch: (error): WriteFailure => ({
      text:
        error instanceof MaiaClientError && error.code === "saturated"
          ? "A folder chooser is already open."
          : "The folder chooser did not open. Type the path instead.",
    }),
    try: () => pickShellFolder(bridge.command),
  }).pipe(Effect.map(Option.fromNullishOr));

/** The shell's native menu bar as a page program; a shell that refuses it changes nothing. */
const menuBinderOf =
  (bridge: ShellBridge): ShellParts["bindMenu"] =>
  (menus, run) =>
    Effect.tryPromise(() =>
      bindShellMenu(
        { invoke: bridge.command, openChannel: bridge.openChannel },
        menus,
        run,
      ),
    ).pipe(Effect.ignore);

/** The shell's app icon badge as a page program; a shell that refuses it changes nothing. */
const badgeSetterOf =
  (bridge: ShellBridge): ShellParts["setBadge"] =>
  (count) =>
    Effect.tryPromise(() => setShellBadge(bridge.command, count)).pipe(
      Effect.ignore,
    );

/** The shell's own chrome the page drives: its native menu bar and app badge. */
const chromeOf = (bridge: ShellBridge) => ({
  bindMenu: menuBinderOf(bridge),
  setBadge: badgeSetterOf(bridge),
});

/** A connection and the runtime every program of its page runs in. */
const pageOf = (connection: ConnectionService): PageConnection => ({
  connection,
  runtime: ManagedRuntime.make(Layer.succeed(Connection, connection)),
});

/**
 * The local Node's page. A shell that pairs signs out by forgetting its
 * pairing, so the boot screen shows the pairing form; one that holds its
 * Node's own credential keeps it, and a sign-out changes nothing.
 */
const localPageOf = (
  bridge: ShellBridge,
  { pairing }: ShellCapabilities,
  boot: Boot,
): PageConnection =>
  pageOf(
    makeShellConnection(bridge, "local", pairing ? boot.forget : undefined),
  );

/** Passes once the boot screen finds the Node ready: at once when it already is. */
const whenReady = (boot: Boot) =>
  SubscriptionRef.changes(boot.state).pipe(
    Stream.filter((state) => state.step === "ready"),
    Stream.take(1),
    Stream.runDrain,
  );

/**
 * The Nodes a shell lists, read through its own Node's registry once that
 * Node is ready: a read while the shell still sets it up or starts it would
 * find no Node and show it as offline until the next read.
 */
const shellNodeList = (local: ConnectionService, boot: Boot) =>
  Effect.andThen(
    whenReady(boot),
    readNode((client, options) => client.listRemoteNodes({}, options)),
  ).pipe(Effect.map(shellNodesOf), Effect.provideService(Connection, local));

/** Whether the local Node reports that an update would interrupt nothing (D-410). */
const nodeIdleOf = (local: ConnectionService) =>
  readNode((client, options) => client.showNodeUpdateStatus(options)).pipe(
    Effect.map((status) => status.idle),
    Effect.provideService(Connection, local),
  );

/** The live reads run while the Node is ready: the sign-in state follows the boot screen. */
const signedInWhileReady = (boot: Boot, status: SignInStatus) =>
  Stream.runForEach(SubscriptionRef.changes(boot.state), (state) =>
    Effect.sync(() => {
      status.set(state.step === "ready" ? "signed-in" : "starting");
    }),
  );

/**
 * Another Node's page: the shell holds its credential too, so the page is
 * signed in at once. A Node that does not answer shows the frame's offline
 * state, never a sign-in. A paired Node's sign-out is `forget`.
 */
const remoteConnectionOf = (
  bridge: ShellBridge,
  entry: NodeEntry,
  forget?: Effect.Effect<void>,
) => {
  const connection = makeShellConnection(bridge, entry.route.target, forget);
  connection.status.set("signed-in");
  return connection;
};

/** The Nodes a shell that pairs keeps, from the shell's own store: no Node needs to answer. */
const pairedNodesOf = (bridge: ShellBridge) =>
  Effect.tryPromise({
    catch: faultOf,
    try: () => listShellNodes(bridge.command),
  });

const PAIRED = "paired:";

/** A pick of a paired Node shows its page and makes it the Node the shell opens on. */
const pickPairedOf =
  (bridge: ShellBridge, nodes: NodeSwitch<HostPage>) => (entry: NodeEntry) => {
    nodes.select(entry);
    const { target } = entry.route;
    if (target.startsWith(PAIRED))
      Effect.runFork(
        Effect.ignore(
          Effect.tryPromise(() =>
            selectShellNode(bridge.command, target.slice(PAIRED.length)),
          ),
        ),
      );
  };

/** Shows the page of the Node the shell opens on, or the local page, with its pairing form, when the shell keeps no pairing. */
const showActive = (bridge: ShellBridge, nodes: NodeSwitch<HostPage>) =>
  pairedNodesOf(bridge).pipe(
    Effect.map((listed) => listed.find(({ active }) => active)),
    Effect.flatMap((active) =>
      Effect.sync(() => {
        nodes.select(
          active === undefined ? LOCAL_SHELL_NODE : pairedEntryOf(active),
        );
      }),
    ),
    Effect.ignore,
  );

/**
 * A shell that pairs shows its active Node: each Node the boot screen finds
 * ready (at launch, after a pairing, or the next one once a pairing is
 * forgotten) opens that Node's page.
 */
const followActive = (
  bridge: ShellBridge,
  boot: Boot,
  nodes: NodeSwitch<HostPage>,
) =>
  SubscriptionRef.changes(boot.state).pipe(
    Stream.filter(({ step }) => step === "ready" || step === "pairing"),
    Stream.map((state) =>
      state.step === "ready" ? state.instanceId : undefined,
    ),
    Stream.changes,
    Stream.runForEach(() => showActive(bridge, nodes)),
  );

/**
 * The pairing actions of `entry`'s page. Each reads the shell's status and
 * shows the active Node's page before it ends, so the page that follows is
 * the one the shell now opens on. A removal names `entry`'s own Node.
 */
const pairingOf =
  (bridge: ShellBridge, boot: Boot, nodes: NodeSwitch<HostPage>) =>
  ({ route: { target } }: NodeEntry): NonNullable<NodeChoice["pairing"]> => {
    const settled = Effect.andThen(boot.refresh, showActive(bridge, nodes));
    const nodeId = target.startsWith(PAIRED)
      ? target.slice(PAIRED.length)
      : undefined;
    return {
      pair: (input) =>
        Effect.andThen(shellLifecycleOf(bridge.command).pair(input), settled),
      unpair: Effect.tryPromise(() =>
        unpairShellNode(bridge.command, nodeId),
      ).pipe(Effect.ignore, Effect.andThen(settled)),
    };
  };

/** Runs a program on a Node over its own page's connection, which the first run or pick of that Node makes. */
const runOnOf =
  (nodes: NodeSwitch<HostPage>): NodeChoice["runOn"] =>
  (entry, program) =>
    Effect.suspend(() =>
      Effect.provideService(
        program,
        Connection,
        nodes.pageOf(entry).connection,
      ),
    );

/** What the shell offers on its own machine's Node page alone. */
const ownPartsOf = (bridge: ShellBridge, { capabilities }: ShellParts) => ({
  ...(bridge.localOperator ? { ownNode: true as const } : {}),
  ...(capabilities.folderPicker ? { pickFolder: folderChooserOf(bridge) } : {}),
  ...(capabilities.secretEntry ? { secretEntry: true as const } : {}),
});

/**
 * What each page offers of the shell's Nodes: the list, read through the
 * local Node or, where the shell pairs, from the Nodes the shell keeps; the
 * pick of one; and, where the shell pairs, pairing another.
 */
const choicesOf = (
  bridge: ShellBridge,
  shell: ShellParts,
  local: PageConnection,
) => {
  const paired = shell.capabilities.pairing;
  const list = paired
    ? Effect.map(pairedNodesOf(bridge), (listed) => listed.map(pairedEntryOf))
    : shellNodeList(local.connection, shell.boot);
  return (
    nodes: NodeSwitch<HostPage>,
    entry: NodeEntry,
    pairing?: NodeChoice["pairing"],
  ): NodeChoice => ({
    current: entry,
    list,
    ...(pairing === undefined ? {} : { pairing }),
    runOn: runOnOf(nodes),
    select: paired ? pickPairedOf(bridge, nodes) : nodes.select,
  });
};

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
