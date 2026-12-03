import type { SignInStatus } from "@maiaos/sdk/browser/effect";
import type { ShellCapabilities } from "@maiaos/sdk/shell";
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
  makeShellConnection,
  type PageConnection,
  type ShellBridge,
} from "../connection";

import {
  type Boot,
  bridgeKindOf,
  capabilitiesAtBoot,
  makeBoot,
  shellLifecycleOf,
} from "./boot";

/** What a page a shell hosts has beside its connection: the boot screen's program and what the shell offers. */
export type ShellParts = {
  readonly boot: Boot;
  /** Read once, when the page connected. */
  readonly capabilities: ShellCapabilities;
  /** Tells the shell the page mounted: the first run reports, every later run does nothing. */
  readonly reportReady: Effect.Effect<void>;
};

/** A page's connection, with the shell's parts where a shell hosts it. */
export type HostPage = PageConnection & { readonly shell?: ShellParts };

/** The live reads run while the Node is ready: the sign-in state follows the boot screen. */
const signedInWhileReady = (boot: Boot, status: SignInStatus) =>
  Stream.runForEach(SubscriptionRef.changes(boot.state), (state) =>
    Effect.sync(() => {
      status.set(state.step === "ready" ? "signed-in" : "starting");
    }),
  );

/**
 * The page of a window a shell hosts: it asks the shell once what it
 * offers, then runs the boot screen's program for the page's life, over a
 * connection that reaches the Node through the shell's bridge.
 */
export const makeShellPage = (bridge: ShellBridge): Effect.Effect<HostPage> =>
  Effect.gen(function* () {
    const capabilities = yield* capabilitiesAtBoot(bridge.command);
    const lifecycle = shellLifecycleOf(bridge.command);
    const boot = yield* makeBoot(lifecycle);
    const reportReady = yield* Effect.cached(Effect.ignore(lifecycle.ready));
    const connection = makeShellConnection(bridge);
    const runtime = ManagedRuntime.make(Layer.succeed(Connection, connection));
    runtime.runFork(
      Effect.all([boot.run, signedInWhileReady(boot, connection.status)], {
        concurrency: "unbounded",
      }),
    );
    return { connection, runtime, shell: { boot, capabilities, reportReady } };
  });

/** The shell's page of this window, which React reads through `useSyncExternalStore`. */
export type ShellPageStore = {
  /** None until the bridge loaded and the shell answered what it offers. */
  current(): HostPage | undefined;
  /** Starts making the page at the first listener; tells each listener once the page exists. */
  readonly subscribe: (listener: () => void) => () => void;
};

const showIn =
  (page: SubscriptionRef.SubscriptionRef<Option.Option<HostPage>>) =>
  (ready: HostPage) =>
    SubscriptionRef.set(page, Option.some(ready));

/** A store that makes the shell page once, over the bridge `load` gives. */
export const makeShellPageStore = (
  load: Effect.Effect<ShellBridge>,
): ShellPageStore => {
  const made = Effect.runSync(
    Effect.cached(load.pipe(Effect.flatMap(makeShellPage))),
  );
  const page = Effect.runSync(SubscriptionRef.make(Option.none<HostPage>()));
  const started = Effect.runSync(
    Effect.cached(Effect.forkDetach(made.pipe(Effect.flatMap(showIn(page))))),
  );
  return {
    current: () =>
      Option.getOrUndefined(Effect.runSync(SubscriptionRef.get(page))),
    subscribe: (listener) => {
      Effect.runSync(started);
      const fiber = Effect.runFork(
        Stream.runForEach(SubscriptionRef.changes(page), () =>
          Effect.sync(listener),
        ),
      );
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
