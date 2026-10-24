import type { KeyId } from "@earendil-works/pi-tui";
import * as Context from "effect/Context";
import * as Data from "effect/Data";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { type ModeLedger, NO_MODES, observe, resetBytes } from "./modes.js";

/** The exit code of a program that a signal ended, as a shell reports it. */
const EXIT_SIGNALLED = 130;
const SHUTDOWN_SIGNALS = ["SIGHUP", "SIGINT", "SIGTERM"] as const;
/** The error of a raw-mode change on a terminal that has gone: nothing remains to restore. */
const TERMINAL_GONE = "EIO";

export type ScreenSize = { readonly columns: number; readonly rows: number };

/** What the dashboard shows and which keys end it. */
export type Screen = {
  readonly quitKeys: readonly KeyId[];
  readonly render: (size: ScreenSize) => readonly string[];
};

/** The part of pi-tui the dashboard uses; a test stands in for it. */
export type Surface = {
  readonly drain: () => Promise<void>;
  readonly matches: (input: string, key: KeyId) => boolean;
  readonly show: (
    paint: () => string[],
    onInput: (input: string) => void,
  ) => void;
  readonly size: () => ScreenSize;
  readonly start: () => void;
  readonly stop: () => void;
};

type Write = (chunk: string, callback?: () => void) => unknown;

/** The part of the process the adapter touches; `process` itself fits. */
export type TerminalHost = {
  readonly kill: (pid: number, signal: "SIGSTOP") => unknown;
  readonly off: (event: string, listener: () => void) => unknown;
  readonly on: (event: string, listener: () => void) => unknown;
  readonly pid: number;
  readonly stdin: {
    readonly isTTY?: boolean;
    readonly setRawMode?: (mode: boolean) => unknown;
  };
  readonly stdout: { readonly isTTY?: boolean; write: Write };
};

/**
 * Why the terminal could not serve the dashboard: standard input or output
 * is not a terminal, pi-tui is missing, or a pi-tui callback threw.
 */
export class TerminalFailure extends Data.TaggedError("TerminalFailure")<{
  readonly cause?: unknown;
  readonly reason: "callback" | "missing" | "no-terminal";
}> {}

export class DashboardTerminal extends Context.Service<
  DashboardTerminal,
  {
    /**
     * Shows the screen until a quit key (0) or a shutdown signal (130) ends
     * it, restores the terminal, then returns the exit code.
     */
    readonly run: (screen: Screen) => Effect.Effect<number, TerminalFailure>;
  }
>()("maia/cli/DashboardTerminal") {}

/** How a surface loads: the first terminal use imports pi-tui, startup never does. */
export type LoadSurface = Effect.Effect<Surface, TerminalFailure>;

/** One dashboard run: the process, its surface and what the run has seen. */
type Session = {
  /** The first failure of the release, which can no longer reach the program. */
  failure?: { readonly cause: unknown };
  readonly host: TerminalHost;
  /** The modes seen on. */
  ledger: ModeLedger;
  readonly outcome: Deferred.Deferred<number, TerminalFailure>;
  readonly screen: Screen;
  readonly surface: Surface;
  /** Whether job control has stopped the dashboard. */
  suspended: boolean;
};

const ignoringGoneTerminal = (action: () => void): void => {
  try {
    action();
  } catch (error) {
    const code: unknown =
      error instanceof Error ? Reflect.get(error, "code") : undefined;
    if (code !== TERMINAL_GONE) throw error;
  }
};

/**
 * Resets every mode still on and leaves raw mode. It runs at exit too, so it
 * stays synchronous. A write to a terminal that has gone fails later, as an
 * `error` event that `watch` in bootstrap/exit.ts absorbs; the raw-mode
 * change throws at once.
 */
const restore = (session: Session): void => {
  const bytes = resetBytes(session.ledger);
  session.ledger = NO_MODES;
  if (bytes !== "") session.host.stdout.write(bytes);
  ignoringGoneTerminal(() => {
    session.host.stdin.setRawMode?.(false);
  });
};

/** Stops pi-tui, then resets whatever it left on, even when it fails to stop. */
const leave = (session: Session): void => {
  try {
    ignoringGoneTerminal(session.surface.stop);
  } finally {
    restore(session);
  }
};

/**
 * pi-tui writes its modes to `process.stdout` itself, so the ledger listens
 * to that stream until the release gives the terminal back.
 */
const listen = (session: Session): (() => void) => {
  const { stdout } = session.host;
  const original = stdout.write;
  stdout.write = (chunk, callback) => {
    session.ledger = observe(session.ledger, chunk);
    return original.call(stdout, chunk, callback);
  };
  return () => {
    stdout.write = original;
  };
};

const end = (session: Session, code: number): void => {
  Deferred.doneUnsafe(session.outcome, Effect.succeed(code));
};

/** Runs a pi-tui callback; a throw fails the outcome instead of the process. */
const attempt = <T>(session: Session, fallback: T, action: () => T): T => {
  try {
    return action();
  } catch (error) {
    Deferred.doneUnsafe(
      session.outcome,
      Effect.fail(new TerminalFailure({ cause: error, reason: "callback" })),
    );
    return fallback;
  }
};

const present = (session: Session): void => {
  const { screen, surface } = session;
  surface.show(
    () => attempt(session, [], () => [...screen.render(surface.size())]),
    (input) => {
      attempt(session, undefined, () => {
        if (screen.quitKeys.some((key) => surface.matches(input, key)))
          end(session, 0);
      });
    },
  );
  attempt(session, undefined, surface.start);
};

/**
 * SIGTSTP leaves the terminal and stops; SIGCONT re-enters it, which draws the
 * whole screen again. A failure of either reaches the program instead of
 * escaping the handler.
 */
const suspend = (session: Session) => (): void => {
  attempt(session, undefined, () => {
    leave(session);
    session.suspended = true;
    session.host.kill(session.host.pid, "SIGSTOP");
  });
};

const resume = (session: Session) => (): void => {
  if (!session.suspended) return;
  session.suspended = false;
  attempt(session, undefined, () => {
    session.surface.start();
  });
};

const onExit = (session: Session) => (): void => {
  restore(session);
};

/**
 * Takes the terminal: the mode ledger, the shutdown and job-control signals and
 * the last-resort exit hook. Returns how to give them back.
 */
const take = (session: Session): (() => void) => {
  const unlisten = listen(session);
  const shutdown = () => {
    end(session, EXIT_SIGNALLED);
  };
  const handlers: (readonly [string, () => void])[] = [
    ...SHUTDOWN_SIGNALS.map((signal) => [signal, shutdown] as const),
    ["SIGTSTP", suspend(session)],
    ["SIGCONT", resume(session)],
    ["exit", onExit(session)],
  ];
  handlers.forEach(([event, handler]) => session.host.on(event, handler));
  return () => {
    unlisten();
    handlers.forEach(([event, handler]) => session.host.off(event, handler));
  };
};

const keep = (session: Session, cause: unknown): void => {
  session.failure ??= { cause };
};

/**
 * Gives the terminal back on every way out: drains its input, restores it and
 * detaches. A failure of either step cannot reach the program from here, so
 * the session keeps the first and the run fails with it once the scope closes.
 */
const release = (session: Session, detach: () => void): Effect.Effect<void> => {
  const drain = Effect.tryPromise({
    catch: (error) => error,
    try: () => session.surface.drain(),
  }).pipe(
    Effect.catch((error) =>
      Effect.sync(() => {
        keep(session, error);
      }),
    ),
  );
  const finish = Effect.sync(() => {
    try {
      leave(session);
    } catch (error) {
      keep(session, error);
    } finally {
      detach();
    }
  });
  return Effect.ensuring(drain, finish);
};

/** Holds the terminal until the outcome; the scope releases it on every way out. */
const hold = (session: Session): Effect.Effect<number, TerminalFailure> =>
  Effect.gen(function* () {
    yield* Effect.acquireRelease(
      Effect.sync(() => take(session)),
      (detach) => release(session, detach),
    );
    yield* Effect.sync(() => {
      present(session);
    });
    return yield* Deferred.await(session.outcome);
  }).pipe(Effect.scoped);

const run = (
  host: TerminalHost,
  load: LoadSurface,
  screen: Screen,
): Effect.Effect<number, TerminalFailure> =>
  Effect.gen(function* () {
    if (host.stdin.isTTY !== true || host.stdout.isTTY !== true)
      return yield* new TerminalFailure({ reason: "no-terminal" });
    const session: Session = {
      host,
      ledger: NO_MODES,
      outcome: yield* Deferred.make<number, TerminalFailure>(),
      screen,
      surface: yield* load,
      suspended: false,
    };
    const code = yield* hold(session);
    return session.failure === undefined
      ? code
      : yield* new TerminalFailure({
          cause: session.failure.cause,
          reason: "callback",
        });
  });

/** The terminal service over a process and a way to load pi-tui. */
export const terminalLayer = (host: TerminalHost, load: LoadSurface) =>
  Layer.succeed(DashboardTerminal, {
    run: (screen) => run(host, load, screen),
  });
