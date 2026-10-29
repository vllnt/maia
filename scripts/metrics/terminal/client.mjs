import { Buffer } from "node:buffer";
import { spawn } from "node:child_process";
import { performance } from "node:perf_hooks";
import { clearTimeout, setTimeout } from "node:timers";

/**
 * A client of the tool on a script(1) PTY. The runner types into it and
 * scans, then drops, its output, so a client never waits on the runner.
 */

/** @typedef {Readonly<{ columns: number; environment: Readonly<NodeJS.ProcessEnv>; rows: number }>} Screen */
/**
 * @typedef {Readonly<{
 *   close: () => Promise<void>;
 *   waitFor: (markers: ReadonlyArray<string>, timeout: number) => Promise<number>;
 *   write: (text: string) => void;
 * }>} Client
 */
/** @typedef {{ pending: Set<string>; reject: (error: Error) => void; resolve: (time: number) => void; tail: string; timer: NodeJS.Timeout }} Watcher */

/** @param {string} value */
export const shellQuote = (value) => `'${value.replaceAll("'", `'\\''`)}'`;

/** The command script(1) runs: size the PTY, then become the client. @param {ReadonlyArray<string>} argv @param {Screen} screen */
export const clientCommand = (argv, { columns, rows }) =>
  `stty cols ${String(columns)} rows ${String(rows)} && exec ${argv.map(shellQuote).join(" ")}`;

/** A marker as the bytes of its UTF-8 form, one character per byte. @param {string} marker */
const asBytes = (marker) => Buffer.from(marker, "utf8").toString("latin1");

/** Longer than any marker, so a marker split across two reads still counts. */
const overlap = 64;

/** @param {Set<Watcher>} watchers @param {Watcher} watcher @param {Error} [error] */
const settle = (watchers, watcher, error) => {
  watchers.delete(watcher);
  clearTimeout(watcher.timer);
  if (error === undefined) watcher.resolve(performance.now());
  else watcher.reject(error);
};

/** @param {Set<Watcher>} watchers @param {ReadonlyArray<string>} markers @param {number} timeout @returns {Promise<number>} */
const addWatcher = (watchers, markers, timeout) =>
  new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      const missing = markers.join(", ");
      settle(
        watchers,
        watcher,
        new Error(`the client drew no ${missing} within ${String(timeout)} ms`),
      );
    }, timeout);
    /** @type {Watcher} */
    const watcher = {
      pending: new Set(markers.map(asBytes)),
      reject,
      resolve,
      tail: "",
      timer,
    };
    watchers.add(watcher);
  });

/**
 * Markers awaited in a byte stream: `scan` settles each watcher whose
 * markers all appeared since its `add`, `fail` rejects the rest.
 */
export const markerWatchers = () => {
  /** @type {Set<Watcher>} */
  const watchers = new Set();
  return {
    /** @param {ReadonlyArray<string>} markers @param {number} timeout */
    add: (markers, timeout) => addWatcher(watchers, markers, timeout),
    /** @param {Error} error */
    fail: (error) => {
      [...watchers].forEach((watcher) => {
        settle(watchers, watcher, error);
      });
    },
    /** @param {Buffer} chunk */
    scan: (chunk) => {
      const bytes = chunk.toString("latin1");
      [...watchers].forEach((watcher) => {
        const text = watcher.tail + bytes;
        [...watcher.pending]
          .filter((marker) => text.includes(marker))
          .forEach((marker) => watcher.pending.delete(marker));
        watcher.tail = text.slice(-overlap);
        if (watcher.pending.size === 0) settle(watchers, watcher);
      });
    },
  };
};

/**
 * Follows a client process: its output feeds the watchers, and its exit
 * fails every watcher still waiting.
 * @param {import("node:child_process").ChildProcessWithoutNullStreams} child
 */
const follow = (child) => {
  const watchers = markerWatchers();
  /** @type {{ exited: Error | undefined }} */
  const state = { exited: undefined };
  /** @param {string} reason */
  const end = (reason) => {
    state.exited = new Error(`the client ${reason}`);
    watchers.fail(state.exited);
  };
  child.stdout.on("data", watchers.scan);
  // The attach command's errors reach the PTY; stderr holds script(1)'s own.
  child.stderr.resume();
  child.on("error", (error) => {
    end(`did not start (${error.message})`);
  });
  child.on("exit", (code, signal) => {
    end(`exited (${String(code ?? signal)})`);
  });
  return { exited: () => state.exited, watchers };
};

/**
 * script(1) is the harness, not the tool: killing it hangs up the PTY, and
 * the client exits the way a closed terminal makes it.
 * @param {import("node:child_process").ChildProcess} child @param {boolean} exited
 * @returns {Promise<void>}
 */
const closeChild = (child, exited) =>
  new Promise((resolve) => {
    if (exited) resolve();
    else
      child.once("exit", () => {
        resolve();
      });
    child.kill("SIGKILL");
  });

/**
 * Starts a client. `waitFor` resolves with the `performance.now()` time at
 * which the last of the markers arrived in the client's output after the
 * call, and fails when the client exits first or the timeout passes.
 * @param {ReadonlyArray<string>} argv @param {Screen} screen
 * @returns {Client}
 */
export const startClient = (argv, screen) => {
  const command = clientCommand(argv, screen);
  const child = spawn(
    "script",
    ["-q", "-E", "never", "-c", command, "/dev/null"],
    {
      env: screen.environment,
    },
  );
  const { exited, watchers } = follow(child);
  return {
    close: () => closeChild(child, exited() !== undefined),
    waitFor: (markers, timeout) => {
      const error = exited();
      return error === undefined
        ? watchers.add(markers, timeout)
        : Promise.reject(error);
    },
    write: (text) => {
      child.stdin.write(Buffer.from(text, "utf8"));
    },
  };
};
