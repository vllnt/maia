import { spawnSync } from "node:child_process";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import { isDirectRun } from "../dev/environment.mjs";

/**
 * Records what a story's verifier read, so a run on a published canary
 * can become the verifier's test fixture. When `MAIA_BENCH_RECORDS` names
 * a folder, the verifier's CLI is this program: it runs the CLI it stands
 * in for (`MAIA_BENCH_RECORD_CLI`) with the same arguments and input,
 * prints what that printed, exits with its code and logs the call
 * (`MAIA_BENCH_RECORD_LOG`). After the verifier, `<story>-<n>.json` holds
 * the runner's record (`MAIA_BENCH_EXPECTED`) and each reply, keyed as the
 * stand-in CLI (`fixtures/bench-stories/fake-maia.sh`) reads them.
 *
 * @typedef {Readonly<{ arguments: ReadonlyArray<string>; status: number | null; stderr: string; stdout: string }>} Call
 * @typedef {Readonly<Record<string, string | undefined>>} Environment
 */

/** A reply as the stand-in CLI prints it: JSON when the call printed JSON. @param {Call} call */
const replyOf = ({ status, stderr, stdout }) => {
  const text = status === 0 || stderr.trim() === "" ? stdout : stderr;
  /** @type {unknown} */
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    body = text;
  }
  return status === 0 ? { body } : { body, status };
};

/**
 * The calls as the stand-in CLI's replies: `<arguments>` for the first
 * call and `<arguments>#<n>` for the nth, `--json` aside.
 * @param {ReadonlyArray<Call>} calls
 */
export const worldOf = (calls) => {
  /** @type {Map<string, number>} */
  const seen = new Map();
  return calls.map((call) => {
    const key = call.arguments.filter((each) => each !== "--json").join(" ");
    const count = (seen.get(key) ?? 0) + 1;
    seen.set(key, count);
    return [count === 1 ? key : `${key}#${String(count)}`, replyOf(call)];
  });
};

/** A variable of this process's environment, by name. @param {string} name */
const variable = (name) => process.env[name];

/** The calls a log holds, one JSON line each. @param {string} log @returns {Call[]} */
const callsIn = (log) =>
  readFileSync(log, "utf8")
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => {
      /** @type {Call} */
      const call = JSON.parse(line);
      return call;
    });

/** The first `<story>-<n>` no recording in `records` holds yet. @param {string} records @param {string} story */
const freeName = (records, story) => {
  const name = Array.from(
    { length: 1000 },
    (_, index) => `${story}-${String(index + 1)}`,
  ).find((each) => !existsSync(join(records, `${each}.log`)));
  if (name === undefined)
    throw new Error(`${records} holds a thousand recordings of ${story}`);
  return name;
};

/**
 * Writes `<name>.json`: the runner's record at `expected`, if any, and
 * the replies the log holds.
 * @param {string} records @param {string} name @param {string | undefined} expected
 */
const saveRecording = (records, name, expected) => {
  /** @type {unknown} */
  const record =
    expected === undefined
      ? undefined
      : JSON.parse(readFileSync(expected, "utf8"));
  const world = worldOf(callsIn(join(records, `${name}.log`)));
  writeFileSync(
    join(records, `${name}.json`),
    `${JSON.stringify({ record, world }, undefined, 2)}\n`,
  );
};

/**
 * When `records` names a folder, the environment that makes a verifier's
 * CLI this recorder, and a `save` that writes the recording after it;
 * otherwise `environment` unchanged and no `save`. `records` is
 * `MAIA_BENCH_RECORDS` unless a caller names one.
 * @param {Readonly<{ environment: Environment; records?: string | undefined; story: string }>} options
 * @returns {{ environment: Environment; save?: () => void }}
 */
export const recorded = ({
  environment,
  records = variable("MAIA_BENCH_RECORDS"),
  story,
}) => {
  if (records === undefined || records === "") return { environment };
  mkdirSync(records, { recursive: true });
  const name = freeName(records, story);
  const shim = join(records, `${name}-cli`);
  writeFileSync(
    shim,
    `#!/bin/sh\nexec "${process.execPath}" "${fileURLToPath(import.meta.url)}" "$@"\n`,
    { mode: 0o755 },
  );
  writeFileSync(join(records, `${name}.log`), "");
  return {
    environment: {
      ...environment,
      ["MAIA_BENCH_CLI"]: shim,
      ["MAIA_BENCH_RECORD_CLI"]: environment.MAIA_BENCH_CLI ?? "maia",
      ["MAIA_BENCH_RECORD_LOG"]: join(records, `${name}.log`),
    },
    save: () => {
      saveRecording(records, name, environment.MAIA_BENCH_EXPECTED);
    },
  };
};

/** What the caller piped in, or nothing when it piped nothing. */
const inputOf = () => {
  if (process.stdin.isTTY) return "";
  try {
    return readFileSync(0, "utf8");
  } catch {
    return "";
  }
};

/** The recorder itself: runs the CLI it stands in for and logs the call. */
const recordCall = () => {
  const arguments_ = process.argv.slice(2);
  const ran = spawnSync(
    variable("MAIA_BENCH_RECORD_CLI") ?? "maia",
    arguments_,
    {
      encoding: "utf8",
      input: inputOf(),
      maxBuffer: 64 * 1024 * 1024,
    },
  );
  const call = {
    arguments: arguments_,
    status: ran.status,
    stderr: ran.stderr,
    stdout: ran.stdout,
  };
  appendFileSync(
    variable("MAIA_BENCH_RECORD_LOG") ?? "",
    `${JSON.stringify(call)}\n`,
  );
  process.stdout.write(ran.stdout);
  process.stderr.write(ran.stderr);
  process.exitCode = ran.status ?? 1;
};

if (isDirectRun(import.meta.url)) recordCall();
