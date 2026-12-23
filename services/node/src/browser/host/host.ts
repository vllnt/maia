import { join } from "node:path";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import {
  type BrowserDriver,
  type BrowserNetworkScope,
  MAX_BROWSER_SCREENSHOT_BYTES,
  MAX_BROWSER_TITLE_LENGTH,
  MAX_BROWSER_URL_LENGTH,
} from "@maiaos/protocol";
import {
  Clock,
  Config,
  Context,
  DateTime,
  Duration,
  Effect,
  Exit,
  Fiber,
  FileSystem,
  Option,
  Schedule,
  Scope,
  Semaphore,
} from "effect";
import type { Browser, BrowserContext, Page } from "playwright-core";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";
import {
  type BrowserAutomation,
  openAutomationDriver,
} from "../automation/index.js";
import {
  actionFailed,
  type BrowserActionInput,
  builtInDriver,
  errorMessage,
  type PageDriver,
  step,
} from "../automation/index.js";
import {
  type BrowserNetwork,
  type BrowserProxy,
  type BrowserProxyCredential,
  type BrowserRefusal,
  systemBrowserNetwork,
} from "../network/index.js";
import { openBrowserProxy, portOf } from "../network/index.js";

import type { BrowserMemory } from "./memory.js";
import {
  BROWSER_VIEWPORT,
  type BrowserClosure,
  type BrowserLimits,
  DEFAULT_BROWSER_LIMITS,
} from "./policy.js";

/** The page a context shows; both values come from the page: untrusted data. */
export type BrowserPageState = {
  readonly title: string;
  readonly url: string;
};

export type BrowserHostService = {
  readonly act: (
    sessionId: string,
    input: BrowserActionInput,
  ) => Effect.Effect<{ readonly page: BrowserPageState }, NodeRuntimeError>;
  /**
   * Admits the Session's dev server preview on `port` from now on, in its
   * open browser and in one it opens later; without a port it admits none.
   */
  readonly allowPreview: (
    sessionId: string,
    port?: number,
  ) => Effect.Effect<void>;
  /** Closes the Session's context; false when it had none. A reason marks a close the Node made itself. */
  readonly close: (
    sessionId: string,
    reason?: BrowserClosure,
  ) => Effect.Effect<boolean>;
  readonly navigate: (
    sessionId: string,
    url: string,
  ) => Effect.Effect<
    { readonly page: BrowserPageState; readonly status?: number },
    NodeRuntimeError
  >;
  /** Opens the Session's browser, or returns the open one when its network still matches. */
  readonly open: (
    sessionId: string,
    network: BrowserNetworkScope,
  ) => Effect.Effect<
    {
      readonly driver: BrowserDriver;
      readonly network: BrowserNetworkScope;
      readonly openedAt: string;
    },
    NodeRuntimeError
  >;
  readonly openSessions: Effect.Effect<readonly string[]>;
  /** Checks memory and closes idle contexts once; the service repeats it on its own. */
  readonly reap: Effect.Effect<void>;
  readonly screenshot: (
    sessionId: string,
    fullPage: boolean,
  ) => Effect.Effect<
    { readonly page: BrowserPageState; readonly png: Uint8Array },
    NodeRuntimeError
  >;
  readonly snapshot: (
    sessionId: string,
    maxBytes: number,
  ) => Effect.Effect<
    {
      readonly page: BrowserPageState;
      readonly snapshot: string;
      readonly truncated: boolean;
    },
    NodeRuntimeError
  >;
};

/** The Node's Session browsers: one headless Chromium each, owned by this service's scope. */
export class BrowserHost extends Context.Service<
  BrowserHost,
  BrowserHostService
>()("@maiaos/node/browser/BrowserHost") {}

export type BrowserHostOptions = {
  /** The external automation CLI; without it every Session uses the built-in driver. */
  readonly automation?: BrowserAutomation;
  /** Extra Chromium switches, for tests alone. */
  readonly launchArguments?: readonly string[];
  readonly limits?: Partial<BrowserLimits>;
  readonly memory: BrowserMemory;
  readonly network?: BrowserNetwork;
  /** Called after the Node closed a browser itself: idle, over memory or with its Session. */
  readonly onClosed?: (
    sessionId: string,
    reason: BrowserClosure,
  ) => Effect.Effect<void>;
};

/** One Session's own Chromium, its one context, its driver and the private directory they use. */
type Entry = {
  readonly browser: Browser;
  readonly context: BrowserContext;
  readonly credential: BrowserProxyCredential;
  readonly driver: PageDriver;
  lastUsed: number;
  readonly lock: Semaphore.Semaphore;
  readonly network: BrowserNetworkScope;
  readonly openedAt: string;
  page: Page;
  readonly scope: Scope.Closeable;
};

/** The network gate, open while any Session's browser is. */
type Running = {
  readonly proxy: BrowserProxy;
  readonly scope: Scope.Closeable;
};

/** One host's state: its browsers by Session, each Session's preview port, and the gate while one is open. */
type HostState = {
  readonly entries: Map<string, Entry>;
  readonly lifecycle: Semaphore.Semaphore;
  readonly limits: BrowserLimits;
  readonly options: BrowserHostOptions;
  readonly previews: Map<string, number>;
  running?: Running;
};

const failure = (
  code: NodeRuntimeError["code"],
  message: string,
  retryable = false,
): NodeRuntimeError => makeNodeRuntimeError(code, message, retryable);

const notOpen = (): NodeRuntimeError =>
  failure(
    "browser_not_open",
    "This Session has no open browser: call browser.open first.",
  );

const blockedNavigation = (
  host: string,
  reason: BrowserRefusal,
): NodeRuntimeError =>
  failure(
    "browser_navigation_blocked",
    `The browser's network policy refused ${host} (${reason}).`,
  );

const ENVIRONMENT_NAMES = ["HOME", "LANG", "PATH", "TMPDIR"] as const;

/** The whole environment the browser process gets: no tokens, credentials or Maia variables. */
const browserEnvironment: Effect.Effect<Record<string, string>> = Effect.map(
  Effect.forEach(ENVIRONMENT_NAMES, (name) =>
    Effect.map(
      Effect.orElseSucceed(Config.option(Config.String(name)), Option.none),
      (value) => (Option.isSome(value) ? [[name, value.value] as const] : []),
    ),
  ),
  (pairs) => Object.fromEntries(pairs.flat()),
);

/** WebRTC may send UDP through the proxy alone, which carries none, so it cannot reach past the gate. */
const LAUNCH_ARGUMENTS = [
  "--force-webrtc-ip-handling-policy=disable_non_proxied_udp",
  "--disable-background-networking",
  "--no-first-run",
];

const NOT_INSTALLED_PATTERN =
  /executable doesn't exist|Cannot find (?:module|package)|ERR_MODULE_NOT_FOUND/iu;

/** A launch that found no Playwright or no Chromium is `browser_not_installed`; any other failure may pass. */
export const launchFailure = (error: unknown): NodeRuntimeError =>
  NOT_INSTALLED_PATTERN.test(error instanceof Error ? error.message : "")
    ? failure(
        "browser_not_installed",
        "This Node has no browser: install Chromium for the Node's playwright-core version.",
      )
    : failure(
        "browser_unavailable",
        "The Node could not start its browser.",
        true,
      );

/** Closes a Playwright object and ignores a failure: Playwright may have closed it already. */
const closeQuietly = (target: {
  readonly close: () => Promise<void>;
}): Effect.Effect<void> =>
  Effect.tryPromise(() => target.close()).pipe(Effect.ignore);

/** A Playwright step that takes no timeout of its own, held to the action limit so a busy page cannot stall it. */
const boundedStep = <TValue>(
  label: string,
  limits: BrowserLimits,
  run: () => Promise<TValue>,
): Effect.Effect<TValue, NodeRuntimeError> =>
  step(label, run).pipe(
    Effect.timeoutOrElse({
      duration: Duration.millis(limits.actionTimeoutMilliseconds),
      orElse: () => Effect.fail(actionFailed(`${label} timed out.`)),
    }),
  );

/** The page's title and URL. */
const pageState = (
  page: Page,
  limits: BrowserLimits,
): Effect.Effect<BrowserPageState, NodeRuntimeError> =>
  boundedStep("Reading the page", limits, () => page.title()).pipe(
    Effect.map((title) => ({
      title: title.slice(0, MAX_BROWSER_TITLE_LENGTH),
      url: (page.url() || "about:blank").slice(0, MAX_BROWSER_URL_LENGTH),
    })),
  );

/** Cuts `text` to `maxBytes` of UTF-8 at the last whole line that fits. */
export const truncateUtf8 = (
  text: string,
  maxBytes: number,
): { readonly text: string; readonly truncated: boolean } => {
  const bytes = new TextEncoder().encode(text);
  if (bytes.byteLength <= maxBytes) return { text, truncated: false };
  const cut = new TextDecoder()
    .decode(bytes.slice(0, maxBytes))
    .replace(/�$/u, "");
  const lastLine = cut.lastIndexOf("\n");
  return { text: lastLine > 0 ? cut.slice(0, lastLine) : cut, truncated: true };
};

/** `[::1]` and `::1` name the same host. */
const sameHost = (left: string, right: string): boolean =>
  left.replace(/^\[(.*)\]$/u, "$1") === right.replace(/^\[(.*)\]$/u, "$1");

/** Closes the gate once no Session's browser uses it. */
const shutDownGate = (state: HostState): Effect.Effect<void> =>
  Effect.suspend(() => {
    const current = state.running;
    if (current === undefined || state.entries.size > 0) return Effect.void;
    delete state.running;
    return Scope.close(current.scope, Exit.void);
  });

const startGate = (
  state: HostState,
): Effect.Effect<Running, NodeRuntimeError> =>
  Effect.suspend(() => {
    if (state.running !== undefined) return Effect.succeed(state.running);
    return Effect.gen(function* () {
      const scope = yield* Scope.make();
      const proxy = yield* openBrowserProxy(
        state.options.network ?? systemBrowserNetwork,
      ).pipe(Scope.provide(scope));
      const running = { proxy, scope };
      state.running = running;
      return running;
    });
  });

/**
 * Closes a Session's browser to the end, whatever interrupts the caller.
 * The scope's close interrupts a request still running on the page rather
 * than waiting for a page that may never answer.
 */
const dropEntry = (
  state: HostState,
  sessionId: string,
): Effect.Effect<boolean> =>
  Effect.uninterruptible(
    Effect.gen(function* () {
      const entry = state.entries.get(sessionId);
      if (entry === undefined) return false;
      state.entries.delete(sessionId);
      state.running?.proxy.revoke(entry.credential.password);
      yield* Effect.ignoreCause(Scope.close(entry.scope, Exit.void));
      yield* shutDownGate(state);
      return true;
    }),
  );

const closeEntry =
  (state: HostState): BrowserHostService["close"] =>
  (sessionId, reason) =>
    state.lifecycle
      .withPermits(1)(dropEntry(state, sessionId))
      .pipe(
        Effect.tap((closed) =>
          closed && reason !== undefined && state.options.onClosed !== undefined
            ? state.options.onClosed(sessionId, reason)
            : Effect.void,
        ),
      );

/** The process IDs a browser reports through its CDP session. */
const processIdsOf = (browser: Browser) =>
  Effect.acquireUseRelease(
    Effect.tryPromise(() => browser.newBrowserCDPSession()),
    (session) =>
      Effect.map(
        Effect.tryPromise(() => session.send("SystemInfo.getProcessInfo")),
        (info) => info.processInfo.map(({ id }) => id),
      ),
    (session) => Effect.tryPromise(() => session.detach()).pipe(Effect.ignore),
  );

/** The resident memory of every process every open browser reports, or none when one cannot say. */
const browserMemory = (
  state: HostState,
): Effect.Effect<Option.Option<number>> =>
  Effect.suspend(() => {
    const browsers = [...state.entries.values()].map(({ browser }) => browser);
    if (browsers.length === 0) return Effect.succeed(Option.some(0));
    return Effect.forEach(browsers, processIdsOf).pipe(
      Effect.flatMap((processIds) => state.options.memory(processIds.flat())),
      Effect.orElseSucceed(() => Option.none<number>()),
    );
  });

const overMemory = (state: HostState): Effect.Effect<boolean> =>
  Effect.map(browserMemory(state), (bytes) =>
    Option.match(bytes, {
      onNone: () => true,
      onSome: (value) => value > state.limits.maximumMemoryBytes,
    }),
  );

const requireRoom = (state: HostState): Effect.Effect<void, NodeRuntimeError> =>
  Effect.gen(function* () {
    if (state.entries.size >= state.limits.maximumContexts)
      return yield* Effect.fail(
        failure(
          "browser_limit_reached",
          `This Node holds its limit of ${String(state.limits.maximumContexts)} open browsers: close one or wait.`,
          true,
        ),
      );
    if (yield* overMemory(state))
      return yield* Effect.fail(
        failure(
          "browser_unavailable",
          "The browser's memory is over the Node's cap or cannot be measured.",
          true,
        ),
      );
  });

const unavailable = (message: string): NodeRuntimeError =>
  failure("browser_unavailable", message, true);

/** A private directory for one Session's profile and daemon, removed with the scope; a failed removal never stops the rest of a close. */
const privateDirectory = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  return yield* Effect.acquireRelease(
    fileSystem.makeTempDirectory({ prefix: "maia-browser-" }),
    (directory) =>
      Effect.ignoreCause(fileSystem.remove(directory, { recursive: true })),
  );
}).pipe(
  Effect.provide(NodeFileSystem.layer),
  Effect.mapError(() =>
    unavailable("The Node could not make the browser's private directory."),
  ),
);

const noEndpoint = (): NodeRuntimeError =>
  unavailable("The browser named no debugging endpoint.");

/** Chromium's `DevToolsActivePort` lines: the port, and the browser's endpoint path. */
const parseEndpoint = (text: string) => {
  const [port, path] = text.trim().split("\n");
  return port !== undefined &&
    /^\d{1,5}$/u.test(port) &&
    path !== undefined &&
    /^\/devtools\/browser\/[0-9a-f-]{36}$/u.test(path)
    ? Effect.succeed({
        endpoint: `ws://127.0.0.1:${port}${path}`,
        port: Number(port),
      })
    : Effect.fail(noEndpoint());
};

/** The browser's own debugging endpoint on loopback, as Chromium writes it into the profile soon after it starts. */
const debuggingEndpoint = (profile: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const text = yield* Effect.mapError(
      fileSystem.readFileString(join(profile, "DevToolsActivePort")),
      noEndpoint,
    );
    return yield* parseEndpoint(text);
  }).pipe(
    Effect.retry({ schedule: Schedule.spaced(Duration.millis(50)), times: 60 }),
    Effect.provide(NodeFileSystem.layer),
  );

type Launch = {
  readonly credential: BrowserProxyCredential;
  readonly directory: string;
  readonly external: boolean;
  readonly options: BrowserHostOptions;
};

/** Chromium's switches: the external driver reaches the browser over a debugging port on loopback, so its launch alone opens one. */
const launchArguments = ({ external, options }: Launch): string[] => [
  ...LAUNCH_ARGUMENTS,
  ...(external ? ["--remote-debugging-port=0"] : []),
  ...(options.launchArguments ?? []),
];

/** Playwright stays outside the Node bundle; a Node without it, or without its Chromium, has no browser. */
const launchChromium = Effect.fn("BrowserHost.launchChromium")(function* (
  launch: Launch,
) {
  const { chromium } = yield* Effect.tryPromise({
    catch: launchFailure,
    try: () => import("playwright-core"),
  });
  const environment = yield* browserEnvironment;
  return yield* Effect.tryPromise({
    catch: launchFailure,
    try: () =>
      chromium.launchPersistentContext(join(launch.directory, "profile"), {
        acceptDownloads: false,
        args: launchArguments(launch),
        env: environment,
        handleSIGHUP: false,
        handleSIGINT: false,
        handleSIGTERM: false,
        headless: true,
        proxy: { bypass: "<-loopback>", ...launch.credential },
        serviceWorkers: "block",
        timeout: 30_000,
        viewport: BROWSER_VIEWPORT,
      }),
  });
});

/** The browser behind a launched context, with the Node's timeouts, and its first page. */
const preparedPage = (context: BrowserContext, limits: BrowserLimits) =>
  Effect.gen(function* () {
    const browser = context.browser();
    if (browser === null)
      return yield* Effect.fail(unavailable("The browser has no process."));
    context.setDefaultTimeout(limits.actionTimeoutMilliseconds);
    context.setDefaultNavigationTimeout(limits.navigationTimeoutMilliseconds);
    const page =
      context.pages()[0] ??
      (yield* boundedStep("Opening a page", limits, () => context.newPage()));
    return { browser, page };
  });

/**
 * The debugging ports the gate refuses to every Session. Their finalizer
 * comes before the launch, so the scope frees them after Chromium closes.
 */
const reservedPorts = (proxy: BrowserProxy) =>
  Effect.acquireRelease(
    Effect.sync(() => new Set<number>()),
    (ports) =>
      Effect.sync(() => {
        ports.forEach((port) => {
          proxy.release(port);
        });
      }),
  );

type DriverGround = {
  readonly directory: string;
  readonly ports: Set<number>;
  readonly proxy: BrowserProxy;
};

const driverFor = (
  state: HostState,
  { directory, ports, proxy }: DriverGround,
) => {
  const { automation } = state.options;
  if (automation === undefined)
    return Effect.succeed(
      builtInDriver(state.limits.actionTimeoutMilliseconds),
    );
  return Effect.gen(function* () {
    const { endpoint, port } = yield* debuggingEndpoint(
      join(directory, "profile"),
    );
    proxy.reserve(port);
    ports.add(port);
    return yield* openAutomationDriver(
      automation,
      { directory, endpoint },
      state.limits,
    );
  });
};

/**
 * One Session's browser in `scope`: its private directory, its Chromium
 * behind the gate with this credential, and its driver. The scope closes
 * them: Chromium first, so a command the driver's daemon still runs ends
 * at once, then the daemon, the reserved debugging port and the directory.
 */
type Grant = {
  readonly credential: BrowserProxyCredential;
  readonly proxy: BrowserProxy;
};

const launchEntry = (
  state: HostState,
  { credential, proxy }: Grant,
  scope: Scope.Closeable,
) =>
  Effect.gen(function* () {
    const directory = yield* privateDirectory;
    const ports = yield* reservedPorts(proxy);
    const context = yield* Effect.acquireRelease(
      launchChromium({
        credential,
        directory,
        external: state.options.automation !== undefined,
        options: state.options,
      }),
      closeQuietly,
    );
    const { browser, page } = yield* preparedPage(context, state.limits);
    const driver = yield* driverFor(state, { directory, ports, proxy });
    yield* Effect.addFinalizer(() => closeQuietly(context));
    return { browser, context, driver, page };
  }).pipe(Scope.provide(scope));

type OpenRequest = {
  readonly network: BrowserNetworkScope;
  readonly sessionId: string;
};

/** Gives back a credential no browser took, and the gate when no browser holds it. */
const releaseGrant = (
  state: HostState,
  proxy: BrowserProxy,
  password: string,
) =>
  Effect.suspend(() => {
    proxy.revoke(password);
    return shutDownGate(state);
  });

/** Launches a Session's browser in a fresh scope, closing whatever it started when the launch fails. */
const launchScoped = (state: HostState, grant: Grant) =>
  Effect.gen(function* () {
    const scope = yield* Scope.make();
    const opened = yield* launchEntry(state, grant, scope).pipe(
      Effect.mapError((error) =>
        error.code === "browser_not_installed"
          ? error
          : unavailable("The Node could not open a browser."),
      ),
      Effect.onError(() => Scope.close(scope, Exit.void)),
    );
    return { ...opened, scope };
  });

/**
 * Opens a Session's browser. An interruption can stop the launch itself;
 * the host records or closes the gate it starts and the browser it
 * launched before anything else runs, so an interruption leaves neither.
 */
const openContext = (state: HostState, { network, sessionId }: OpenRequest) =>
  Effect.gen(function* () {
    yield* requireRoom(state);
    const lock = yield* Semaphore.make(1);
    return yield* Effect.uninterruptibleMask((restore) =>
      Effect.gen(function* () {
        const { proxy } = yield* startGate(state);
        const credential = proxy.grant(network, state.previews.get(sessionId));
        const opened = yield* restore(
          launchScoped(state, { credential, proxy }),
        ).pipe(
          Effect.onError(() => releaseGrant(state, proxy, credential.password)),
        );
        const openedAt = DateTime.formatIso(yield* DateTime.now);
        state.entries.set(sessionId, {
          ...opened,
          credential,
          lastUsed: yield* Clock.currentTimeMillis,
          lock,
          network,
          openedAt,
        });
        return { driver: opened.driver.kind, network, openedAt };
      }),
    );
  });

const openEntry =
  (state: HostState): BrowserHostService["open"] =>
  (sessionId, network) =>
    state.lifecycle.withPermits(1)(
      Effect.gen(function* () {
        const current = state.entries.get(sessionId);
        if (current?.network === network)
          return {
            driver: current.driver.kind,
            network,
            openedAt: current.openedAt,
          };
        if (current !== undefined) yield* dropEntry(state, sessionId);
        return yield* openContext(state, { network, sessionId });
      }),
    );

type PageUse<TValue> = (
  entry: Entry,
  proxy: BrowserProxy,
) => Effect.Effect<TValue, NodeRuntimeError>;

const closedMidway = (): NodeRuntimeError =>
  failure(
    "browser_not_open",
    "The Session's browser closed before this request finished.",
  );

/**
 * Runs `work` as a fiber the Session's scope owns: a close interrupts it
 * instead of waiting for a page that may never answer. An interruption
 * reaches the caller while it waits and no sooner, and the caller stops
 * the fiber before it gives up the Session's lock.
 */
const ownedBy = <TValue>(
  entry: Entry,
  work: Effect.Effect<TValue, NodeRuntimeError>,
): Effect.Effect<TValue, NodeRuntimeError> =>
  Effect.uninterruptibleMask((restore) =>
    Effect.forkIn(work, entry.scope).pipe(
      Effect.flatMap((fiber) =>
        Effect.onInterrupt(restore(Fiber.await(fiber)), () =>
          Fiber.interrupt(fiber),
        ),
      ),
    ),
  ).pipe(
    Effect.flatMap((exit) =>
      Exit.hasInterrupts(exit) ? Effect.fail(closedMidway()) : exit,
    ),
  );

/** One request on a Session's page, serialized with its others, that marks the context used. */
const withPage = <TValue>(
  state: HostState,
  sessionId: string,
  use: PageUse<TValue>,
): Effect.Effect<TValue, NodeRuntimeError> =>
  Effect.suspend(() => {
    const entry = state.entries.get(sessionId);
    const proxy = state.running?.proxy;
    if (entry === undefined || proxy === undefined)
      return Effect.fail(notOpen());
    const work = Effect.gen(function* () {
      entry.lastUsed = yield* Clock.currentTimeMillis;
      if (entry.page.isClosed())
        entry.page = yield* boundedStep("Opening a page", state.limits, () =>
          entry.context.newPage(),
        );
      return yield* use(entry, proxy);
    });
    return entry.lock.withPermits(1)(
      Effect.suspend(() =>
        state.entries.get(sessionId) === entry
          ? ownedBy(entry, work)
          : Effect.fail(notOpen()),
      ),
    );
  });

/** Loads `url`, naming the gate's refusal when the gate stopped the load or its redirect. */
const loadChecked = (entry: Entry, proxy: BrowserProxy, url: string) =>
  Effect.gen(function* () {
    const { password } = entry.credential;
    proxy.clearBlocked(password);
    const response = yield* Effect.tryPromise({
      catch: (error) => {
        const blocked = proxy.blocked(password);
        return blocked === undefined
          ? actionFailed(`The navigation failed: ${errorMessage(error)}`)
          : blockedNavigation(blocked.host, blocked.reason);
      },
      try: () => entry.page.goto(url, { waitUntil: "load" }),
    });
    const blocked = proxy.blocked(password);
    if (
      blocked !== undefined &&
      response !== null &&
      sameHost(new URL(response.url()).hostname, blocked.host)
    )
      return yield* Effect.fail(
        blockedNavigation(blocked.host, blocked.reason),
      );
    return response;
  });

const navigatePage =
  (state: HostState): BrowserHostService["navigate"] =>
  (sessionId, url) =>
    withPage(state, sessionId, (entry, proxy) =>
      Effect.gen(function* () {
        const target = new URL(url);
        const host = target.hostname;
        yield* proxy
          .admit(entry.credential.password, { host, port: portOf(target) })
          .pipe(Effect.mapError((reason) => blockedNavigation(host, reason)));
        const response = yield* loadChecked(entry, proxy, url);
        const page = yield* pageState(entry.page, state.limits);
        const status = response?.status();
        return status === undefined || status < 100 || status > 599
          ? { page }
          : { page, status };
      }),
    );

const snapshotPage =
  (state: HostState): BrowserHostService["snapshot"] =>
  (sessionId, maxBytes) =>
    withPage(state, sessionId, (entry) =>
      Effect.gen(function* () {
        const tree = yield* entry.driver.snapshot(entry.page);
        const cut = truncateUtf8(tree, maxBytes);
        return {
          page: yield* pageState(entry.page, state.limits),
          snapshot: cut.text,
          truncated: cut.truncated,
        };
      }),
    );

const actOnPage =
  (state: HostState): BrowserHostService["act"] =>
  (sessionId, input) =>
    withPage(state, sessionId, (entry) =>
      entry.driver.act(input, entry.page).pipe(
        Effect.andThen(pageState(entry.page, state.limits)),
        Effect.map((page) => ({ page })),
      ),
    );

const screenshotPage =
  (state: HostState): BrowserHostService["screenshot"] =>
  (sessionId, fullPage) =>
    withPage(state, sessionId, (entry) =>
      Effect.gen(function* () {
        const png = yield* entry.driver.screenshot(fullPage, entry.page);
        if (png.byteLength > MAX_BROWSER_SCREENSHOT_BYTES)
          return yield* Effect.fail(
            actionFailed(
              `The screenshot is ${String(png.byteLength)} bytes, over the 2 MiB limit: capture the viewport instead of the full page.`,
            ),
          );
        return { page: yield* pageState(entry.page, state.limits), png };
      }),
    );

const reapOnce = (state: HostState): Effect.Effect<void> =>
  Effect.gen(function* () {
    if (state.entries.size === 0) return;
    const close = closeEntry(state);
    if (yield* overMemory(state)) {
      yield* Effect.logWarning("maia.node.browser.memory_cap");
      yield* Effect.forEach(
        [...state.entries.keys()],
        (sessionId) => close(sessionId, "memory"),
        { discard: true },
      );
      return;
    }
    const now = yield* Clock.currentTimeMillis;
    const idle = [...state.entries]
      .filter(
        ([, entry]) => now - entry.lastUsed >= state.limits.idleMilliseconds,
      )
      .map(([sessionId]) => sessionId);
    yield* Effect.forEach(idle, (sessionId) => close(sessionId, "idle"), {
      discard: true,
    });
  });

/** Closes every Session's browser and the gate, as the host's scope ends. */
const closeAll = (state: HostState): Effect.Effect<void> =>
  state.lifecycle.withPermits(1)(
    Effect.forEach(
      [...state.entries.keys()],
      (sessionId) => dropEntry(state, sessionId),
      { discard: true },
    ).pipe(Effect.andThen(shutDownGate(state))),
  );

const allowPreviewOf =
  (state: HostState): BrowserHostService["allowPreview"] =>
  (sessionId, port) =>
    Effect.sync(() => {
      if (port === undefined) state.previews.delete(sessionId);
      else state.previews.set(sessionId, port);
      const entry = state.entries.get(sessionId);
      if (entry !== undefined)
        state.running?.proxy.preview(entry.credential.password, port);
    });

const serviceOf = (state: HostState): BrowserHostService => ({
  act: actOnPage(state),
  allowPreview: allowPreviewOf(state),
  close: closeEntry(state),
  navigate: navigatePage(state),
  open: openEntry(state),
  openSessions: Effect.sync(() => [...state.entries.keys()]),
  reap: reapOnce(state),
  screenshot: screenshotPage(state),
  snapshot: snapshotPage(state),
});

/**
 * The Node's browser service for the life of its scope. Each Session gets
 * its own Chromium behind the network gate, so no driver can reach another
 * Session's page; the gate opens with the first browser and closes with the
 * last, so an idle Node runs no browser at all.
 */
export const makeBrowserHost = (
  options: BrowserHostOptions,
): Effect.Effect<BrowserHostService, never, Scope.Scope> =>
  Effect.gen(function* () {
    const state: HostState = {
      entries: new Map(),
      lifecycle: yield* Semaphore.make(1),
      limits: { ...DEFAULT_BROWSER_LIMITS, ...options.limits },
      options,
      previews: new Map(),
    };
    yield* Effect.addFinalizer(() => closeAll(state));
    const service = serviceOf(state);
    yield* service.reap.pipe(
      Effect.repeat({
        schedule: Schedule.spaced(
          Duration.millis(state.limits.sampleIntervalMilliseconds),
        ),
      }),
      Effect.forkScoped,
    );
    return service;
  });
