import {
  type BrowserAction,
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
  Option,
  Schedule,
  Scope,
  Semaphore,
} from "effect";
import type { Browser, BrowserContext, Page } from "playwright-core";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../runtime/errors/index.js";

import {
  type BrowserNetwork,
  type BrowserProxy,
  type BrowserProxyCredential,
  type BrowserRefusal,
  systemBrowserNetwork,
} from "./gate.js";
import type { BrowserMemory } from "./memory.js";
import {
  BROWSER_VIEWPORT,
  type BrowserClosure,
  type BrowserLimits,
  DEFAULT_BROWSER_LIMITS,
} from "./policy.js";
import { openBrowserProxy } from "./proxy.js";

/** The page a context shows; both values come from the page: untrusted data. */
export type BrowserPageState = {
  readonly title: string;
  readonly url: string;
};

export type BrowserActionInput = {
  readonly action: BrowserAction;
  readonly key?: string;
  readonly ref: string;
  readonly submit?: boolean;
  readonly text?: string;
  readonly values?: readonly string[];
};

export type BrowserHostService = {
  readonly act: (
    sessionId: string,
    input: BrowserActionInput,
  ) => Effect.Effect<{ readonly page: BrowserPageState }, NodeRuntimeError>;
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
  /** Opens the Session's context, or returns the open one when its network still matches. */
  readonly open: (
    sessionId: string,
    network: BrowserNetworkScope,
  ) => Effect.Effect<
    { readonly network: BrowserNetworkScope; readonly openedAt: string },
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

/** The Node's one browser: Playwright's Chromium, headless, owned by this service's scope. */
export class BrowserHost extends Context.Service<
  BrowserHost,
  BrowserHostService
>()("@maiaos/node/browser/BrowserHost") {}

export type BrowserHostOptions = {
  /** Extra Chromium switches, for tests alone. */
  readonly launchArguments?: readonly string[];
  readonly limits?: Partial<BrowserLimits>;
  readonly memory: BrowserMemory;
  readonly network?: BrowserNetwork;
  /** Called after the Node closed a context itself: idle, over memory or with its Session. */
  readonly onClosed?: (
    sessionId: string,
    reason: BrowserClosure,
  ) => Effect.Effect<void>;
};

type Entry = {
  readonly context: BrowserContext;
  readonly credential: BrowserProxyCredential;
  lastUsed: number;
  readonly lock: Semaphore.Semaphore;
  readonly network: BrowserNetworkScope;
  readonly openedAt: string;
  page: Page;
};

type Running = {
  readonly browser: Browser;
  readonly proxy: BrowserProxy;
  readonly scope: Scope.Closeable;
};

/** One host's state: its contexts by Session, and Chromium while one is open. */
type HostState = {
  readonly entries: Map<string, Entry>;
  readonly lifecycle: Semaphore.Semaphore;
  readonly limits: BrowserLimits;
  readonly options: BrowserHostOptions;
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

const actionFailed = (message: string): NodeRuntimeError =>
  failure("browser_action_failed", message);

const refNotFound = (ref: string): NodeRuntimeError =>
  failure(
    "browser_ref_not_found",
    `The page holds no element ${ref} now: take a new snapshot.`,
  );

const blockedNavigation = (
  host: string,
  reason: BrowserRefusal,
): NodeRuntimeError =>
  failure(
    "browser_navigation_blocked",
    `The browser's network policy refused ${host} (${reason}).`,
  );

const errorMessage = (error: unknown): string =>
  error instanceof Error
    ? (error.message.split("\n")[0] ?? "").slice(0, 160)
    : "";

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

/** Playwright stays outside the Node bundle; a Node without it, or without its Chromium, has no browser. */
const launchChromium = Effect.fn("BrowserHost.launchChromium")(function* (
  extra: readonly string[],
) {
  const { chromium } = yield* Effect.tryPromise({
    catch: launchFailure,
    try: () => import("playwright-core"),
  });
  const environment = yield* browserEnvironment;
  return yield* Effect.tryPromise({
    catch: launchFailure,
    try: () =>
      chromium.launch({
        args: [...LAUNCH_ARGUMENTS, ...extra],
        env: environment,
        handleSIGHUP: false,
        handleSIGINT: false,
        handleSIGTERM: false,
        headless: true,
        timeout: 30_000,
      }),
  });
});

/** Closes a Playwright object and ignores a failure: Playwright may have closed it already. */
const closeQuietly = (target: {
  readonly close: () => Promise<void>;
}): Effect.Effect<void> =>
  Effect.tryPromise(() => target.close()).pipe(Effect.ignore);

/** Runs one Playwright step as a typed failure. */
const step = <TValue>(
  label: string,
  run: () => Promise<TValue>,
): Effect.Effect<TValue, NodeRuntimeError> =>
  Effect.tryPromise({
    catch: (error) => actionFailed(`${label} failed: ${errorMessage(error)}`),
    try: run,
  });

const pageState = (
  page: Page,
): Effect.Effect<BrowserPageState, NodeRuntimeError> =>
  Effect.map(
    step("Reading the page", () => page.title()),
    (title) => ({
      title: title.slice(0, MAX_BROWSER_TITLE_LENGTH),
      url: (page.url() || "about:blank").slice(0, MAX_BROWSER_URL_LENGTH),
    }),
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

type Target = ReturnType<Page["locator"]>;

/** The action itself on its one element. */
const actOn = (
  target: Target,
  input: BrowserActionInput,
  timeout: number,
): Effect.Effect<void, NodeRuntimeError> => {
  const label = `The ${input.action}`;
  switch (input.action) {
    case "type":
      return step(label, () => target.fill(input.text ?? "", { timeout })).pipe(
        Effect.andThen(
          input.submit === true
            ? step(label, () => target.press("Enter", { timeout }))
            : Effect.void,
        ),
      );
    case "press":
      return step(label, () => target.press(input.key ?? "", { timeout }));
    case "select":
      return Effect.asVoid(
        step(label, () =>
          target.selectOption([...(input.values ?? [])], { timeout }),
        ),
      );
    case "click":
      return step(label, () => target.click({ timeout }));
  }
};

const performAction = (
  page: Page,
  input: BrowserActionInput,
  timeout: number,
): Effect.Effect<void, NodeRuntimeError> => {
  const target = page.locator(`aria-ref=${input.ref}`);
  const present = Effect.tryPromise({
    catch: () => refNotFound(input.ref),
    try: () => target.count(),
  }).pipe(
    Effect.flatMap((count) =>
      count === 1 ? Effect.void : Effect.fail(refNotFound(input.ref)),
    ),
  );
  return Effect.andThen(present, actOn(target, input, timeout));
};

/** `[::1]` and `::1` name the same host. */
const sameHost = (left: string, right: string): boolean =>
  left.replace(/^\[(.*)\]$/u, "$1") === right.replace(/^\[(.*)\]$/u, "$1");

const shutDownBrowser = (state: HostState): Effect.Effect<void> =>
  Effect.suspend(() => {
    const current = state.running;
    delete state.running;
    return current === undefined
      ? Effect.void
      : Scope.close(current.scope, Exit.void);
  });

/** The gate and Chromium, both in the scope the caller provides. */
const launchRunning = Effect.fn("BrowserHost.launch")(function* (
  options: BrowserHostOptions,
) {
  const proxy = yield* openBrowserProxy(
    options.network ?? systemBrowserNetwork,
  );
  const browser = yield* Effect.acquireRelease(
    launchChromium(options.launchArguments ?? []),
    closeQuietly,
  );
  return { browser, proxy };
});

const startBrowser = (
  state: HostState,
): Effect.Effect<Running, NodeRuntimeError> =>
  Effect.suspend(() => {
    if (state.running !== undefined) return Effect.succeed(state.running);
    return Effect.gen(function* () {
      const scope = yield* Scope.make();
      const started = yield* launchRunning(state.options).pipe(
        Scope.provide(scope),
        Effect.onError(() => Scope.close(scope, Exit.void)),
      );
      const running = { ...started, scope };
      state.running = running;
      return running;
    });
  });

const dropEntry = (
  state: HostState,
  sessionId: string,
): Effect.Effect<boolean> =>
  Effect.gen(function* () {
    const entry = state.entries.get(sessionId);
    if (entry === undefined) return false;
    state.entries.delete(sessionId);
    state.running?.proxy.revoke(entry.credential.password);
    yield* closeQuietly(entry.context);
    if (state.entries.size === 0) yield* shutDownBrowser(state);
    return true;
  });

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

/** The process IDs the running browser reports through its CDP session. */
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

/** The resident memory of every process the running browser reports, or none when it cannot say. */
const browserMemory = (
  state: HostState,
): Effect.Effect<Option.Option<number>> =>
  Effect.suspend(() => {
    const current = state.running;
    if (current === undefined) return Effect.succeed(Option.some(0));
    return processIdsOf(current.browser).pipe(
      Effect.flatMap(state.options.memory),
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

/** A new context behind the gate with this credential, and its first page. */
const newContext = (
  browser: Browser,
  credential: BrowserProxyCredential,
  limits: BrowserLimits,
) =>
  Effect.gen(function* () {
    const context = yield* step("Opening a browser context", () =>
      browser.newContext({
        acceptDownloads: false,
        proxy: { bypass: "<-loopback>", ...credential },
        serviceWorkers: "block",
        viewport: BROWSER_VIEWPORT,
      }),
    );
    context.setDefaultTimeout(limits.actionTimeoutMilliseconds);
    context.setDefaultNavigationTimeout(limits.navigationTimeoutMilliseconds);
    const page = yield* step("Opening a page", () => context.newPage());
    return { context, page };
  }).pipe(
    Effect.mapError(() =>
      failure(
        "browser_unavailable",
        "The Node could not open a browser context.",
        true,
      ),
    ),
  );

/** Gives back a credential no context took, and the browser when no context holds it. */
const releaseGrant = (
  state: HostState,
  proxy: BrowserProxy,
  password: string,
) =>
  Effect.suspend(() => {
    proxy.revoke(password);
    return state.entries.size === 0 ? shutDownBrowser(state) : Effect.void;
  });

type OpenRequest = {
  readonly network: BrowserNetworkScope;
  readonly sessionId: string;
};

const openContext = (state: HostState, { network, sessionId }: OpenRequest) =>
  Effect.gen(function* () {
    yield* requireRoom(state);
    const { browser, proxy } = yield* startBrowser(state);
    const credential = proxy.grant(network);
    const opened = yield* newContext(browser, credential, state.limits).pipe(
      Effect.onError(() => releaseGrant(state, proxy, credential.password)),
    );
    const openedAt = DateTime.formatIso(yield* DateTime.now);
    state.entries.set(sessionId, {
      ...opened,
      credential,
      lastUsed: yield* Clock.currentTimeMillis,
      lock: yield* Semaphore.make(1),
      network,
      openedAt,
    });
    return { network, openedAt };
  });

const openEntry =
  (state: HostState): BrowserHostService["open"] =>
  (sessionId, network) =>
    state.lifecycle.withPermits(1)(
      Effect.gen(function* () {
        const current = state.entries.get(sessionId);
        if (current?.network === network)
          return { network, openedAt: current.openedAt };
        if (current !== undefined) yield* dropEntry(state, sessionId);
        return yield* openContext(state, { network, sessionId });
      }),
    );

type PageUse<TValue> = (
  entry: Entry,
  proxy: BrowserProxy,
) => Effect.Effect<TValue, NodeRuntimeError>;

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
    return entry.lock.withPermits(1)(
      Effect.gen(function* () {
        entry.lastUsed = yield* Clock.currentTimeMillis;
        if (entry.page.isClosed())
          entry.page = yield* step("Opening a page", () =>
            entry.context.newPage(),
          );
        return yield* use(entry, proxy);
      }),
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
        const host = new URL(url).hostname;
        yield* proxy
          .admit(host, entry.network)
          .pipe(Effect.mapError((reason) => blockedNavigation(host, reason)));
        const response = yield* loadChecked(entry, proxy, url);
        const page = yield* pageState(entry.page);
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
        const tree = yield* step("The snapshot", () =>
          entry.page.ariaSnapshot({ mode: "ai" }),
        );
        const cut = truncateUtf8(tree, maxBytes);
        return {
          page: yield* pageState(entry.page),
          snapshot: cut.text,
          truncated: cut.truncated,
        };
      }),
    );

const actOnPage =
  (state: HostState): BrowserHostService["act"] =>
  (sessionId, input) =>
    withPage(state, sessionId, (entry) =>
      performAction(
        entry.page,
        input,
        state.limits.actionTimeoutMilliseconds,
      ).pipe(
        Effect.andThen(pageState(entry.page)),
        Effect.map((page) => ({ page })),
      ),
    );

const screenshotPage =
  (state: HostState): BrowserHostService["screenshot"] =>
  (sessionId, fullPage) =>
    withPage(state, sessionId, (entry) =>
      Effect.gen(function* () {
        const png = yield* step("The screenshot", () =>
          entry.page.screenshot({ fullPage, type: "png" }),
        );
        if (png.byteLength > MAX_BROWSER_SCREENSHOT_BYTES)
          return yield* Effect.fail(
            actionFailed(
              `The screenshot is ${String(png.byteLength)} bytes, over the 2 MiB limit: capture the viewport instead of the full page.`,
            ),
          );
        return {
          page: yield* pageState(entry.page),
          png: new Uint8Array(png),
        };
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

/** Closes every context and the browser, as the host's scope ends. */
const closeAll = (state: HostState): Effect.Effect<void> =>
  state.lifecycle.withPermits(1)(
    Effect.forEach(
      [...state.entries.keys()],
      (sessionId) => dropEntry(state, sessionId),
      { discard: true },
    ).pipe(Effect.andThen(shutDownBrowser(state))),
  );

const serviceOf = (state: HostState): BrowserHostService => ({
  act: actOnPage(state),
  close: closeEntry(state),
  navigate: navigatePage(state),
  open: openEntry(state),
  openSessions: Effect.sync(() => [...state.entries.keys()]),
  reap: reapOnce(state),
  screenshot: screenshotPage(state),
  snapshot: snapshotPage(state),
});

/**
 * The Node's browser service for the life of its scope. It launches
 * Chromium on the first open, gives each Session one context behind the
 * network gate, and closes Chromium with the last context, so an idle Node
 * runs no browser at all.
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
