import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import process from "node:process";
import { setTimeout as delay } from "node:timers/promises";

/**
 * The deterministic dummy Session of the upgrade suite (https://maia-os.vllnt.com/en/docs/maia-node/zero-impact-updates).
 *
 * `node dummy-session.mjs terminal <id> <lines> <interval-ms>` is a plain
 * terminal program. It prints a READY line with its own pid and start time,
 * then `<lines>` numbered lines, one per interval, each carrying a
 * digest of its id and number, and ends with a DONE line that repeats the
 * pid and start time. Anything a restart cuts, repeats, reorders or corrupts
 * shows in the output; a restart that kills and relaunches the program shows
 * in the pid and start time.
 *
 * `evaluateOutput` is the pure side: the oracle compares what a reader saw to
 * what the program must have written.
 */

/** @param {string} id @param {number} number */
export const lineDigest = (id, number) =>
  createHash("sha256")
    .update(`${id}:${String(number)}`)
    .digest("hex")
    .slice(0, 24);

/** The identity of a process: its pid and the start time field of /proc/<pid>/stat, so a reused pid differs. @param {number} pid */
export const processIdentity = (pid) => {
  const stat = readFileSync(`/proc/${String(pid)}/stat`, "utf8");
  // The command name sits in parentheses and may hold spaces; fields count from after the last one.
  const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
  return `${String(pid)}.${fields[19] ?? "?"}`;
};

/** @param {string} id @param {number} number */
export const numberedLine = (id, number) =>
  `L${String(number).padStart(6, "0")} ${lineDigest(id, number)}`;

/** @param {string} id @param {string} identity */
export const readyLine = (id, identity) => `READY ${id} ${identity}`;

/** @param {string} id @param {number} lines @param {string} identity */
export const doneLine = (id, lines, identity) =>
  `DONE ${id} ${String(lines)} ${identity}`;

/**
 * The whole output the program writes, line by line, for a given identity.
 * @param {string} id @param {number} lines @param {string} identity
 */
export const expectedLines = (id, lines, identity) => [
  readyLine(id, identity),
  ...Array.from({ length: lines }, (_, index) => numberedLine(id, index + 1)),
  doneLine(id, lines, identity),
];

/** @typedef {"ok" | "empty" | "identity" | "gap" | "duplicate" | "corrupt" | "truncated" | "incomplete"} OutputKind */
/** @typedef {Readonly<{ kind: OutputKind; detail: string; seen: number }>} OutputVerdict */
/** @typedef {Readonly<{ id: string; lines: number }>} RunShape */
/** @typedef {Readonly<{ identity: string; next: number; done: boolean; failure?: OutputVerdict }>} Cursor */

/** @param {Cursor} cursor @param {OutputKind} kind @param {string} detail @returns {Cursor} */
const failed = (cursor, kind, detail) => ({
  ...cursor,
  failure: { detail, kind, seen: cursor.next - 1 },
});

/** The line number a numbered row claims, or `undefined`. @param {string} row */
const claimedNumber = (row) => {
  const number = Number(row.slice(1, 7));
  return row.startsWith("L") && Number.isInteger(number) ? number : undefined;
};

/** One numbered row against the next number the run must show. @param {Cursor} cursor @param {string} row @param {RunShape} run @returns {Cursor} */
const checkNumbered = (cursor, row, { id }) => {
  const number = claimedNumber(row);
  if (number === undefined)
    return failed(cursor, "corrupt", `unparsable line: ${row}`);
  if (number > cursor.next) {
    return failed(
      cursor,
      "gap",
      `lines ${String(cursor.next)}..${String(number - 1)} missing`,
    );
  }
  if (number < cursor.next) {
    return failed(cursor, "duplicate", `line ${String(number)} repeated`);
  }
  if (row !== numberedLine(id, number)) {
    return failed(cursor, "corrupt", `line ${String(number)} corrupt`);
  }
  return { ...cursor, next: cursor.next + 1 };
};

/** @param {Cursor} cursor @param {string} row @param {RunShape} run @returns {Cursor} */
const checkRow = (cursor, row, run) => {
  if (cursor.failure !== undefined) return cursor;
  if (cursor.done)
    return failed(cursor, "corrupt", `output after DONE: ${row}`);
  if (row === doneLine(run.id, run.lines, cursor.identity)) {
    return cursor.next - 1 === run.lines
      ? { ...cursor, done: true }
      : failed(
          cursor,
          "gap",
          `DONE after ${String(cursor.next - 1)} of ${String(run.lines)} lines`,
        );
  }
  if (row.startsWith("DONE ")) {
    return failed(
      cursor,
      "identity",
      `DONE names another process or count: ${row}`,
    );
  }
  return checkNumbered(cursor, row, run);
};

/** What the rows after READY say once none is wrong. @param {Cursor} cursor @param {RunShape} run @param {Readonly<{ final: boolean; partial: string }>} reader @returns {OutputVerdict} */
const settle = (cursor, run, { final, partial }) => {
  const seen = cursor.next - 1;
  if (cursor.done && partial !== "") {
    return { detail: `bytes after DONE: ${partial}`, kind: "corrupt", seen };
  }
  if (partial !== "") {
    return final
      ? { detail: `ends mid-line: ${partial}`, kind: "truncated", seen }
      : { detail: "a line is still arriving", kind: "ok", seen };
  }
  if (cursor.done)
    return { detail: `${String(run.lines)} lines and DONE`, kind: "ok", seen };
  const detail = `${String(seen)} of ${String(run.lines)} lines`;
  return final
    ? { detail: `only ${detail} and no DONE`, kind: "incomplete", seen }
    : { detail: `${detail} so far`, kind: "ok", seen };
};

/**
 * What a reader's bytes say about the run: the first thing wrong, in the order
 * a person would look (nothing yet, another process, a hole, a repeat, a
 * corrupt line, a cut), or `ok`. `final` says the run must be complete.
 * @param {string} text @param {RunShape} run @param {Readonly<{ final: boolean }>} options @returns {OutputVerdict}
 */
export const evaluateOutput = (text, run, { final }) => {
  // LF ends a line, so a CR (or any added byte) fails the exact row check.
  const rows = text.split("\n");
  // The last row is empty after a final newline, otherwise a line still arriving.
  const [ready, ...rest] = rows.slice(0, -1);
  const partial = rows.at(-1) ?? "";
  if (ready === undefined) {
    return { detail: "no READY line", kind: "empty", seen: 0 };
  }
  const prefix = `READY ${run.id} `;
  const identity = ready.startsWith(prefix) ? ready.slice(prefix.length) : "";
  if (!/^\d+\.\d+$/u.test(identity)) {
    return { detail: `bad READY line: ${ready}`, kind: "corrupt", seen: 0 };
  }
  /** @type {Cursor} */
  const start = { done: false, identity, next: 1 };
  const cursor = rest.reduce((state, row) => checkRow(state, row, run), start);
  return cursor.failure ?? settle(cursor, run, { final, partial });
};

/** Writes the lines in order, one per interval. @param {RunShape} run @param {number} interval */
const writeLines = async ({ id, lines }, interval) => {
  await Array.from({ length: lines }).reduce(
    /** @param {Promise<void>} previous @param {unknown} _ @param {number} index */
    async (previous, _, index) => {
      await previous;
      await delay(interval);
      process.stdout.write(`${numberedLine(id, index + 1)}\n`);
    },
    Promise.resolve(),
  );
};

/** @param {ReadonlyArray<string>} arguments_ */
const runTerminal = async (arguments_) => {
  const [id = "", linesText = "", intervalText = ""] = arguments_;
  const run = { id, lines: Number(linesText) };
  const interval = Number(intervalText);
  if (id === "" || !Number.isInteger(run.lines) || !Number.isFinite(interval)) {
    throw new TypeError(
      "usage: dummy-session terminal <id> <lines> <interval-ms>",
    );
  }
  const identity = processIdentity(process.pid);
  process.stdout.write(`${readyLine(id, identity)}\n`);
  await writeLines(run, interval);
  process.stdout.write(`${doneLine(id, run.lines, identity)}\n`);
};

if (import.meta.url === `file://${process.argv[1] ?? ""}`) {
  const [mode, ...rest] = process.argv.slice(2);
  if (mode !== "terminal") {
    throw new TypeError(
      "usage: dummy-session terminal <id> <lines> <interval-ms>",
    );
  }
  await runTerminal(rest);
}
