import { readdirSync, readFileSync, readlinkSync } from "node:fs";

/**
 * A tool's cost on Linux, read from /proc and summed over its processes: the
 * ones that run one of its executables and carry the scenario's marker.
 */

/** The environment variable that marks the processes of one scenario. */
export const markerVariable = "MAIA_TERMINAL_BENCH";

/** Linux reports /proc/<pid>/stat times in USER_HZ, 100 per second. */
const tickNanoseconds = 10_000_000;

/** @typedef {Readonly<{ executables: ReadonlyArray<string>; marker: string }>} Selection */
/** @typedef {Readonly<{ cpuNanoseconds: number; pssBytes: number; writeBytes: number }>} ProcessUsage */
/** @typedef {Readonly<Record<"terminal.cpu.ms" | "terminal.disk.bytes" | "terminal.memory.bytes", number>>} WindowUsage */

/** The read's result, or undefined once the process exited. @template T @param {() => T} read @returns {T | undefined} */
const optional = (read) => {
  try {
    return read();
  } catch {
    return;
  }
};

/** @param {string} path */
const readText = (path) => optional(() => readFileSync(path, "utf8"));

/** The number after `key:` in a /proc key-value file, or undefined. @param {string} text @param {string} key */
export const fieldOf = (text, key) => {
  const line = text.split("\n").find((entry) => entry.startsWith(`${key}:`));
  const value = Number.parseInt(line?.slice(key.length + 1).trim() ?? "", 10);
  return Number.isFinite(value) ? value : undefined;
};

/** utime + stime of a /proc/<pid>/stat line, in nanoseconds. @param {string} text */
export const statNanoseconds = (text) => {
  const fields = text.slice(text.lastIndexOf(")") + 2).split(" ");
  return (Number(fields[11]) + Number(fields[12])) * tickNanoseconds;
};

/**
 * The larger of the live threads' run time (schedstat, exact) and the
 * process total (stat, 10 ms steps), which keeps the time of threads that
 * exited: a process's time never drops by more than one tick.
 * @param {string} directory
 */
const cpuNanoseconds = (directory) => {
  const tasks = optional(() => readdirSync(`${directory}/task`)) ?? [];
  const runtimes = tasks.flatMap((task) => {
    const text = readText(`${directory}/task/${task}/schedstat`);
    return text === undefined ? [] : [Number(text.split(" ")[0])];
  });
  const stat = readText(`${directory}/stat`);
  const total = stat === undefined ? undefined : statNanoseconds(stat);
  if (runtimes.length === 0) return total;
  const live = runtimes.reduce((sum, value) => sum + value, 0);
  return Math.max(live, total ?? 0);
};

/**
 * One process's usage, or undefined when it exited before the read ended.
 * @param {number} pid @param {string} [root] /proc, or a fixture
 * @returns {ProcessUsage | undefined}
 */
export const readUsage = (pid, root = "/proc") => {
  const directory = `${root}/${String(pid)}`;
  const cpu = cpuNanoseconds(directory);
  const rollup = readText(`${directory}/smaps_rollup`);
  const io = readText(`${directory}/io`);
  if (cpu === undefined || rollup === undefined || io === undefined) return;
  const pss = fieldOf(rollup, "Pss");
  const written = fieldOf(io, "write_bytes");
  if (pss === undefined || written === undefined) {
    throw new Error(
      `${directory}: smaps_rollup or io has no Pss or write_bytes; this kernel is too old for the suite.`,
    );
  }
  return { cpuNanoseconds: cpu, pssBytes: pss * 1024, writeBytes: written };
};

/** @param {string} root */
const pids = (root) =>
  (optional(() => readdirSync(root)) ?? [])
    .filter((name) => /^\d+$/u.test(name))
    .map(Number);

/** Whether a process carries a marker that starts with `prefix`. @param {string} root @param {number} pid @param {string} prefix */
const carries = (root, pid, prefix) =>
  (readText(`${root}/${String(pid)}/environ`) ?? "")
    .split("\0")
    .some((entry) => entry.startsWith(`${markerVariable}=${prefix}`));

/**
 * The tool's processes. Markers have one length, so a prefix match is exact.
 * @param {Selection} selection @param {string} [root]
 */
export const toolProcesses = ({ executables, marker }, root = "/proc") =>
  pids(root).filter(
    (pid) =>
      executables.includes(
        optional(() => readlinkSync(`${root}/${String(pid)}/exe`)) ?? "",
      ) && carries(root, pid, marker),
  );

/** Every process a run started, whatever it runs, for cleanup. @param {string} prefix @param {string} [root] */
export const markedProcesses = (prefix, root = "/proc") =>
  pids(root).filter((pid) => carries(root, pid, prefix));

/** @param {Selection} selection @param {string} root */
const usageOf = (selection, root) =>
  new Map(
    toolProcesses(selection, root).flatMap((pid) => {
      const usage = readUsage(pid, root);
      return usage === undefined ? [] : [[pid, usage]];
    }),
  );

/** @param {ReadonlyMap<number, ProcessUsage>} usage */
const pssOf = (usage) =>
  [...usage.values()].reduce((total, { pssBytes }) => total + pssBytes, 0);

/**
 * `sample` records the memory peak; `finish` returns CPU time and bytes
 * written since the start, and the peak. A process that exits inside the
 * window leaves its usage out.
 * @param {Selection} selection @param {string} [root]
 */
export const usageMeter = (selection, root = "/proc") => {
  const start = usageOf(selection, root);
  let peak = pssOf(start);
  return {
    /** @returns {WindowUsage} */
    finish: () => {
      const end = usageOf(selection, root);
      if (end.size === 0)
        throw new Error("No process of the tool was running at the end.");
      const delta = (/** @type {(usage: ProcessUsage) => number} */ read) =>
        [...end].reduce((total, [pid, usage]) => {
          const before = start.get(pid);
          // A process's counters grow, so a smaller read is noise.
          return (
            total +
            Math.max(0, read(usage) - (before === undefined ? 0 : read(before)))
          );
        }, 0);
      return {
        ["terminal.cpu.ms"]: delta((usage) => usage.cpuNanoseconds) / 1e6,
        ["terminal.disk.bytes"]: Math.max(
          0,
          delta((usage) => usage.writeBytes),
        ),
        ["terminal.memory.bytes"]: Math.max(peak, pssOf(end)),
      };
    },
    sample: () => {
      peak = Math.max(peak, pssOf(usageOf(selection, root)));
    },
  };
};
