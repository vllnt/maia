import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import { constVoid } from "effect/Function";

import type {
  LoadSurface,
  ScreenSize,
  Surface,
  TerminalHost,
} from "../terminal/index.js";

/** What pi-tui writes to turn its modes on, and the reset it writes in reverse. */
export const ENTER =
  "\u001B[?1049h\u001B[?7l\u001B[2J\u001B[H\u001B[?25l\u001B[?2004h\u001B[>7u\u001B[?u\u001B[c";
export const EXIT = "\u001B[<u\u001B[?2004l\u001B[?25h\u001B[?7h\u001B[?1049l";

export type RigOptions = {
  /** The surface rejects `drain`, as a stdin that broke would. */
  readonly drainRejects?: boolean;
  /** The process environment the host reports. */
  readonly env?: Readonly<NodeJS.ProcessEnv>;
  /** The error code of a raw-mode change on a terminal that has gone. */
  readonly goneCode?: string;
  /** The surface leaves every mode on when it stops, as a failed `stop` would. */
  readonly leavesModes?: boolean;
  /** The bytes the surface writes when it starts; every mode of pi-tui by default. */
  readonly modes?: string;
  readonly platform?: NodeJS.Platform;
  readonly size?: ScreenSize;
  /** The surface throws from `start` after it turned its modes on, on the first start or on entering again after a suspend. */
  readonly startThrows?: "first" | "resume";
  readonly stdinIsTTY?: boolean;
  readonly stdoutIsTTY?: boolean;
  /** The surface throws from `stop` before it leaves any mode. */
  readonly stopThrows?: boolean;
};

/** A process and a pi-tui surface that record every call, in order. */
export type Rig = {
  readonly emit: (event: string) => void;
  readonly frames: string[][];
  /** Makes raw-mode changes fail with `goneCode`, as on a terminal that has gone. */
  gone: boolean;
  readonly host: TerminalHost;
  readonly listening: () => string[];
  readonly load: LoadSurface;
  readonly loads: string[];
  /**
   * Every call in order: starts, stops, drains, raw-mode changes and kills. A
   * kill that a listener would catch says so; any other takes the default action.
   */
  readonly log: string[];
  /** Draws the screen; the surface supplies it. */
  paint: () => string[];
  readonly started: Deferred.Deferred<true>;
  /** Sends input to the screen; the surface supplies it. */
  type: (input: string) => void;
  readonly written: string[];
};

type Base = Omit<Rig, "host" | "load">;
type Events = Pick<Rig, "emit" | "listening"> &
  Pick<TerminalHost, "off" | "on">;

/**
 * The listeners of a process, by event name. An emit calls the listeners
 * there were when it began, as Node's does, never one a listener adds.
 */
const makeEvents = (): Events => {
  const listeners = new Map<string, Set<() => void>>();
  return {
    emit: (event) => {
      [...(listeners.get(event) ?? [])].forEach((listener) => {
        listener();
      });
    },
    listening: () =>
      [...listeners]
        .filter(([, items]) => items.size > 0)
        .map(([name]) => name),
    off: (event, listener) => listeners.get(event)?.delete(listener),
    on: (event, listener) =>
      listeners.set(event, (listeners.get(event) ?? new Set()).add(listener)),
  };
};

const makeHost = (
  rig: Base,
  options: RigOptions,
  { listening, off, on }: Events,
): TerminalHost => ({
  env: options.env ?? {},
  kill: (pid, signal) => {
    const caught = listening().includes(signal) ? " (caught)" : "";
    rig.log.push(`kill ${String(pid)} ${signal}${caught}`);
  },
  off,
  on,
  platform: options.platform ?? "linux",
  stdin: {
    isTTY: options.stdinIsTTY ?? true,
    setRawMode: (mode) => {
      const code = options.goneCode ?? "EIO";
      if (rig.gone) throw Object.assign(new Error(code), { code });
      rig.log.push(`raw ${String(mode)}`);
    },
  },
  stdout: {
    isTTY: options.stdoutIsTTY ?? true,
    write: (chunk) => {
      rig.written.push(chunk);
      return true;
    },
  },
});

const makeLifecycle = (
  rig: Base,
  host: TerminalHost,
  options: RigOptions,
): Pick<Surface, "start" | "stop"> => ({
  start: () => {
    rig.log.push("start");
    host.stdout.write(options.modes ?? ENTER);
    rig.frames.push(rig.paint());
    const resumed = rig.log.filter((entry) => entry === "start").length > 1;
    if (options.startThrows === (resumed ? "resume" : "first"))
      throw new Error("start failed");
    Deferred.doneUnsafe(rig.started, Effect.succeed(true));
  },
  stop: () => {
    rig.log.push("stop");
    if (options.stopThrows === true) throw new Error("stop failed");
    if (options.leavesModes !== true) host.stdout.write(EXIT);
  },
});

const makeSurface = (
  rig: Base,
  host: TerminalHost,
  options: RigOptions,
): Surface => ({
  ...makeLifecycle(rig, host, options),
  drain: () => {
    rig.log.push("drain");
    return options.drainRejects === true
      ? Promise.reject(new Error("drain failed"))
      : Promise.resolve();
  },
  matches: (input, key) => input === key,
  show: (paint, onInput) => {
    rig.paint = paint;
    rig.type = onInput;
  },
  size: () => options.size ?? { columns: 100, rows: 30 },
});

/** A deterministic process and surface for the terminal adapter. */
export const makeRig = (options: RigOptions = {}): Effect.Effect<Rig> =>
  Effect.map(Deferred.make<true>(), (started) => {
    const events = makeEvents();
    const rig: Base = {
      emit: events.emit,
      frames: [],
      gone: false,
      listening: events.listening,
      loads: [],
      log: [],
      paint: () => [],
      started,
      type: constVoid,
      written: [],
    };
    const host = makeHost(rig, options, events);
    const surface = makeSurface(rig, host, options);
    return Object.assign(rig, {
      host,
      load: Effect.sync(() => {
        rig.loads.push("surface");
        return surface;
      }),
    });
  });
