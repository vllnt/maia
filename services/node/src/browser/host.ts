import {
  type BrowserAction,
  type BrowserNetworkScope,
  MAX_BROWSER_SCREENSHOT_BYTES,
  MAX_BROWSER_TITLE_LENGTH,
  MAX_BROWSER_URL_LENGTH,
} from "@maiaos/protocol";
import {
  Clock,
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

import type { BrowserMemory } from "./memory.js";
import {
  BROWSER_VIEWPORT,
  type BrowserClosure,
  type BrowserLimits,
  DEFAULT_BROWSER_LIMITS,
} from "./policy.js";
import {
  type BrowserNetwork,
  type BrowserProxy,
  type BrowserProxyCredential,
  type BrowserRefusal,
  openBrowserProxy,
  systemBrowserNetwork,
} from "./proxy.js";

/** The page a context shows; both values come from the page and are untrusted. */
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

/** The only environment the browser process gets: no tokens, credentials or Maia variables. */
const browserEnvironment = (): Record<string, string> =>
  Object.fromEntries(
    ["HOME", "LANG", "PATH", "TMPDIR"].flatMap((name) => {
      const value = process.env[name];
      return value === undefined ? [] : [[name, value]];
    }),
  );

/** WebRTC may send UDP only through the proxy, which carries none, so it cannot reach past the gate. */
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
const launchChromium = (
  extra: readonly string[],
): Effect.Effect<Browser, NodeRuntimeError> =>
  Effect.tryPromise({
    catch: launchFailure,
    try: async () => {
      const { chromium } = await import("playwright-core");
      return chromium.launch({
        args: [...LAUNCH_ARGUMENTS, ...extra],
        env: browserEnvironment(),
        handleSIGHUP: false,
        handleSIGINT: false,
        handleSIGTERM: false,
        headless: true,
        timeout: 30_000,
      });
    },
  });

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
  step("Reading the page", async () => ({
    title: (await page.title()).slice(0, MAX_BROWSER_TITLE_LENGTH),
    url: (page.url() || "about:blank").slice(0, MAX_BROWSER_URL_LENGTH),
  }));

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
  const act = async (): Promise<void> => {
    if (input.action === "type") {
      await target.fill(input.text ?? "", { timeout });
      if (input.submit === true) await target.press("Enter", { timeout });
      return;
    }
    if (input.action === "press") {
      await target.press(input.key ?? "", { timeout });
      return;
    }
    if (input.action === "select") {
      await target.selectOption([...(input.values ?? [])], { timeout });
      return;
    }
    await target.click({ timeout });
  };
  return Effect.andThen(present, step(`The ${input.action}`, act));
};

/** `[::1]` and `::1` name the same host. */
const sameHost = (left: string, right: string): boolean =>
  left.replace(/^\[(.*)\]$/u, "$1") === right.replace(/^\[(.*)\]$/u, "$1");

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
    const limits = { ...DEFAULT_BROWSER_LIMITS, ...options.limits };
    const lifecycle = yield* Semaphore.make(1);
    const entries = new Map<string, Entry>();
    let running: Running | undefined;

    const shutDownBrowser = Effect.suspend(() => {
      const current = running;
      running = undefined;
      return current === undefined
        ? Effect.void
        : Scope.close(current.scope, Exit.void);
    });

    const startBrowser: Effect.Effect<Running, NodeRuntimeError> =
      Effect.suspend(() => {
        if (running !== undefined) return Effect.succeed(running);
        return Effect.gen(function* () {
          const scope = yield* Scope.make();
          const started = yield* Effect.gen(function* () {
            const proxy = yield* openBrowserProxy(
              options.network ?? systemBrowserNetwork,
            );
            const browser = yield* Effect.acquireRelease(
              launchChromium(options.launchArguments ?? []),
              (opened) =>
                Effect.promise(() => opened.close().catch(() => undefined)),
            );
            return { browser, proxy, scope };
          }).pipe(
            Scope.provide(scope),
            Effect.onError(() => Scope.close(scope, Exit.void)),
          );
          running = started;
          return started;
        });
      });

    const dropEntry = (sessionId: string): Effect.Effect<boolean> =>
      Effect.gen(function* () {
        const entry = entries.get(sessionId);
        if (entry === undefined) return false;
        entries.delete(sessionId);
        running?.proxy.revoke(entry.credential.password);
        yield* Effect.promise(() =>
          entry.context.close().catch(() => undefined),
        );
        if (entries.size === 0) yield* shutDownBrowser;
        return true;
      });

    const close: BrowserHostService["close"] = (sessionId, reason) =>
      lifecycle
        .withPermits(1)(dropEntry(sessionId))
        .pipe(
          Effect.tap((closed) =>
            closed && reason !== undefined && options.onClosed !== undefined
              ? options.onClosed(sessionId, reason)
              : Effect.void,
          ),
        );

    /** The resident memory of every process the running browser reports, or none when it cannot say. */
    const browserMemory: Effect.Effect<Option.Option<number>> = Effect.suspend(
      () => {
        const current = running;
        if (current === undefined) return Effect.succeed(Option.some(0));
        return Effect.tryPromise(async () => {
          const session = await current.browser.newBrowserCDPSession();
          try {
            const info = await session.send("SystemInfo.getProcessInfo");
            return info.processInfo.map(({ id }) => id);
          } finally {
            await session.detach().catch(() => undefined);
          }
        }).pipe(
          Effect.flatMap(options.memory),
          Effect.orElseSucceed(() => Option.none<number>()),
        );
      },
    );

    const overMemory = Effect.map(browserMemory, (bytes) =>
      Option.match(bytes, {
        onNone: () => true,
        onSome: (value) => value > limits.maximumMemoryBytes,
      }),
    );

    const requireRoom = Effect.gen(function* () {
      if (entries.size >= limits.maximumContexts)
        return yield* Effect.fail(
          failure(
            "browser_limit_reached",
            `This Node holds its limit of ${String(limits.maximumContexts)} open browsers: close one or wait.`,
            true,
          ),
        );
      if (yield* overMemory)
        return yield* Effect.fail(
          failure(
            "browser_unavailable",
            "The browser's memory is over the Node's cap or cannot be measured.",
            true,
          ),
        );
    });

    const openContext = (sessionId: string, network: BrowserNetworkScope) =>
      Effect.gen(function* () {
        yield* requireRoom;
        const { browser, proxy } = yield* startBrowser;
        const credential = proxy.grant(network);
        const opened = yield* step("Opening a browser context", async () => {
          const context = await browser.newContext({
            acceptDownloads: false,
            proxy: { bypass: "<-loopback>", ...credential },
            serviceWorkers: "block",
            viewport: BROWSER_VIEWPORT,
          });
          context.setDefaultTimeout(limits.actionTimeoutMilliseconds);
          context.setDefaultNavigationTimeout(
            limits.navigationTimeoutMilliseconds,
          );
          return { context, page: await context.newPage() };
        }).pipe(
          Effect.mapError(() =>
            failure(
              "browser_unavailable",
              "The Node could not open a browser context.",
              true,
            ),
          ),
          Effect.onError(() =>
            Effect.sync(() => {
              proxy.revoke(credential.password);
            }).pipe(
              Effect.andThen(
                entries.size === 0 ? shutDownBrowser : Effect.void,
              ),
            ),
          ),
        );
        const openedAt = DateTime.formatIso(yield* DateTime.now);
        entries.set(sessionId, {
          ...opened,
          credential,
          lastUsed: yield* Clock.currentTimeMillis,
          lock: yield* Semaphore.make(1),
          network,
          openedAt,
        });
        return { network, openedAt };
      });

    const open: BrowserHostService["open"] = (sessionId, network) =>
      lifecycle.withPermits(1)(
        Effect.gen(function* () {
          const current = entries.get(sessionId);
          if (current?.network === network)
            return { network, openedAt: current.openedAt };
          if (current !== undefined) yield* dropEntry(sessionId);
          return yield* openContext(sessionId, network);
        }),
      );

    /** One request on a Session's page, serialized with its others, that marks the context used. */
    const withPage = <TValue>(
      sessionId: string,
      use: (
        entry: Entry,
        proxy: BrowserProxy,
      ) => Effect.Effect<TValue, NodeRuntimeError>,
    ): Effect.Effect<TValue, NodeRuntimeError> =>
      Effect.suspend(() => {
        const entry = entries.get(sessionId);
        const proxy = running?.proxy;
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

    const navigate: BrowserHostService["navigate"] = (sessionId, url) =>
      withPage(sessionId, (entry, proxy) =>
        Effect.gen(function* () {
          const host = new URL(url).hostname;
          yield* proxy
            .admit(host, entry.network)
            .pipe(Effect.mapError((reason) => blockedNavigation(host, reason)));
          proxy.clearBlocked(entry.credential.password);
          const refusal = () => proxy.blocked(entry.credential.password);
          const response = yield* Effect.tryPromise({
            catch: (error) => {
              const blocked = refusal();
              return blocked === undefined
                ? actionFailed(`The navigation failed: ${errorMessage(error)}`)
                : blockedNavigation(blocked.host, blocked.reason);
            },
            try: () => entry.page.goto(url, { waitUntil: "load" }),
          });
          const blocked = refusal();
          if (
            blocked !== undefined &&
            response !== null &&
            sameHost(new URL(response.url()).hostname, blocked.host)
          )
            return yield* Effect.fail(
              blockedNavigation(blocked.host, blocked.reason),
            );
          const page = yield* pageState(entry.page);
          const status = response?.status();
          return status === undefined || status < 100 || status > 599
            ? { page }
            : { page, status };
        }),
      );

    const snapshot: BrowserHostService["snapshot"] = (sessionId, maxBytes) =>
      withPage(sessionId, (entry) =>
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

    const act: BrowserHostService["act"] = (sessionId, input) =>
      withPage(sessionId, (entry) =>
        performAction(entry.page, input, limits.actionTimeoutMilliseconds).pipe(
          Effect.andThen(pageState(entry.page)),
          Effect.map((page) => ({ page })),
        ),
      );

    const screenshot: BrowserHostService["screenshot"] = (
      sessionId,
      fullPage,
    ) =>
      withPage(sessionId, (entry) =>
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

    const reap: BrowserHostService["reap"] = Effect.gen(function* () {
      if (entries.size === 0) return;
      if (yield* overMemory) {
        yield* Effect.logWarning("maia.node.browser.memory_cap");
        yield* Effect.forEach(
          [...entries.keys()],
          (sessionId) => close(sessionId, "memory"),
          { discard: true },
        );
        return;
      }
      const now = yield* Clock.currentTimeMillis;
      const idle = [...entries]
        .filter(([, entry]) => now - entry.lastUsed >= limits.idleMilliseconds)
        .map(([sessionId]) => sessionId);
      yield* Effect.forEach(idle, (sessionId) => close(sessionId, "idle"), {
        discard: true,
      });
    });

    yield* Effect.addFinalizer(() =>
      lifecycle.withPermits(1)(
        Effect.forEach([...entries.keys()], dropEntry, { discard: true }).pipe(
          Effect.andThen(shutDownBrowser),
        ),
      ),
    );
    yield* reap.pipe(
      Effect.repeat({
        schedule: Schedule.spaced(
          Duration.millis(limits.sampleIntervalMilliseconds),
        ),
      }),
      Effect.forkScoped,
    );

    return {
      act,
      close,
      navigate,
      open,
      openSessions: Effect.sync(() => [...entries.keys()]),
      reap,
      screenshot,
      snapshot,
    };
  });
