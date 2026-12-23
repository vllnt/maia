import { Buffer } from "node:buffer";
import { readFileSync, writeFileSync, writeSync } from "node:fs";
import { performance } from "node:perf_hooks";
import process from "node:process";
import { fileURLToPath } from "node:url";

import { isDirectRun } from "../../../dev/environment.mjs";

/**
 * What a pane runs: the same bytes for every tool, no network. A measured
 * mode waits on `start` (a FIFO) and creates `done` after its last byte.
 *
 *   marker <text>                    prints @@<text>@@
 *   hold <text>                      clears the pane, prints @@<text>@@ and waits
 *   print <bytes> <start> <done>     colored log lines
 *   lines <count> <start> <done>     plain 100-column lines
 *   redraw <seconds> <start> <done>  30 full alternate-screen frames a second
 */

const escape = "\u001B";
const alphabet =
  "abcdefghijklmnopqrstuvwxyz0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";
const sleeper = new Int32Array(new SharedArrayBuffer(4));

/** @param {number} milliseconds */
const sleep = (milliseconds) => {
  Atomics.wait(sleeper, 0, 0, Math.max(0, milliseconds));
};

/** The marker a scenario looks for in a client's output. @param {string} text */
export const markerOf = (text) => `@@${text}@@`;

/**
 * The line a pane types to run a workload. Every word is a plain path or
 * token, so no tool's key or command syntax can change it.
 * @param {ReadonlyArray<string>} arguments_
 */
export const workloadLine = (arguments_) => {
  const words = [
    process.execPath,
    fileURLToPath(import.meta.url),
    ...arguments_,
  ];
  const unsafe = words.find((word) => !/^[\w./@:+,=-]+$/u.test(word));
  if (unsafe !== undefined)
    throw new Error(`The workload word ${unsafe} needs quoting.`);
  return words.join(" ");
};

/** @param {number} offset @param {number} length */
const textAt = (offset, length) =>
  Array.from(
    { length },
    (_, index) => alphabet[(offset + index) % alphabet.length],
  ).join("");

/** One log line of `print`, 100 columns, colored every fourth line. @param {number} index */
export const logLine = (index) => {
  const text = `${String(index).padStart(8, "0")} ${textAt(index, 91)}`;
  return index % 4 === 0
    ? `${escape}[38;5;${String(16 + (index % 216))}m${text}${escape}[0m\n`
    : `${text}\n`;
};

/** One line of `lines`: its number and 92 letters. @param {number} index */
export const scrollbackLine = (index) =>
  `L${String(index).padStart(6, "0")} ${textAt(index, 92)}\n`;

/** One run of 8 cells, its color from the 256-color palette or true color. @param {number} tone @param {number} run */
const colorOf = (tone, run) =>
  run % 2 === 0
    ? `${escape}[38;5;${String(16 + tone)}m`
    : `${escape}[38;2;${String(tone)};${String((tone * 3) % 256)};${String(255 - tone)}m`;

/**
 * One full frame of `redraw`, inside a synchronized update (DEC 2026):
 * every row drawn again, colors changing every 8 cells, shifted by `index`.
 * @param {Readonly<{ columns: number; index: number; rows: number }>} size
 */
export const frame = ({ columns, index, rows }) => {
  const lines = Array.from({ length: rows }, (_, row) =>
    Array.from({ length: Math.ceil(columns / 8) }, (_, run) => {
      const tone = (row * 7 + run * 3 + index) % 216;
      return `${colorOf(tone, run)}${textAt(tone + index, Math.min(8, columns - run * 8))}`;
    }).join(""),
  );
  return `${escape}[?2026h${escape}[H${lines.join(`${escape}[0m\r\n`)}${escape}[0m${escape}[?2026l`;
};

/** Writes every byte to stdout, waiting while the terminal is full. @param {Buffer} buffer */
const writeAll = (buffer) => {
  if (buffer.length === 0) return;
  let written = 0;
  try {
    written = writeSync(1, buffer);
  } catch (error) {
    if (!(error instanceof Error) || Reflect.get(error, "code") !== "EAGAIN")
      throw error;
    sleep(1);
  }
  writeAll(buffer.subarray(written));
};

/** Repeats a block of lines until `bytes` reach the terminal. @param {number} bytes */
const print = (bytes) => {
  const block = Buffer.from(
    Array.from({ length: 10_000 }, (_, index) => logLine(index)).join(""),
  );
  const write = (/** @type {number} */ left) => {
    if (left <= 0) return;
    writeAll(block.subarray(0, Math.min(left, block.length)));
    write(left - block.length);
  };
  write(bytes);
  writeAll(Buffer.from(`${escape}[0m\n`));
};

/** @param {number} count */
const lines = (count) => {
  const write = (/** @type {number} */ from) => {
    if (from >= count) return;
    const to = Math.min(count, from + 1000);
    const text = Array.from({ length: to - from }, (_, index) =>
      scrollbackLine(from + index + 1),
    ).join("");
    writeAll(Buffer.from(text));
    write(to);
  };
  write(0);
};

/** @param {number} seconds */
const redraw = (seconds) => {
  const interval = 1000 / 30;
  const started = performance.now();
  const draw = (/** @type {number} */ index) => {
    if (index >= seconds * 30) return;
    const { columns, rows } = process.stdout;
    writeAll(Buffer.from(frame({ columns, index, rows })));
    sleep(started + (index + 1) * interval - performance.now());
    draw(index + 1);
  };
  writeAll(Buffer.from(`${escape}[?1049h`));
  draw(0);
  writeAll(Buffer.from(`${escape}[?1049l`));
};

/** Prints a marker; `hold` clears the pane first and then waits. @param {string} mode @param {string} text */
const mark = (mode, text) => {
  const clear = mode === "hold" ? `${escape}[H${escape}[2J` : "";
  writeAll(
    Buffer.from(`${clear}${markerOf(text)}${mode === "hold" ? "" : "\n"}`),
  );
  if (mode === "hold") sleep(Number.POSITIVE_INFINITY);
};

/** @type {Readonly<Record<string, (value: number) => void>>} */
const measured = { lines, print, redraw };

const run = () => {
  const [mode = "", value = "", start, done] = process.argv.slice(2);
  const write = measured[mode];
  if (write === undefined) {
    mark(mode, value);
    return;
  }
  if (start !== undefined) readFileSync(start);
  write(Number(value));
  if (done !== undefined) writeFileSync(done, "");
};

if (isDirectRun(import.meta.url)) run();
