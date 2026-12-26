import { Buffer } from "node:buffer";
import { spawnSync } from "node:child_process";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import { isDirectRun } from "../../dev/environment.mjs";
import { formsOf, valueHolds } from "../security/secret-forms.mjs";

/**
 * Records what a story's verifier read, so a run on a published canary
 * can become the verifier's test fixture. When `MAIA_BENCH_RECORDS` names
 * a folder, the verifier's CLI is this program: it runs the CLI it stands
 * in for (`MAIA_BENCH_RECORD_CLI`) with the same arguments and input,
 * prints what that printed, exits with its code and logs the call
 * (`MAIA_BENCH_RECORD_LOG`) in a private scratch folder. After the
 * verifier, `<story>-<n>.json` holds the runner's record
 * (`MAIA_BENCH_EXPECTED`) and each reply, keyed as the stand-in CLI
 * (`fixtures/bench-stories/fake-maia.sh`) reads them, redacted
 * (`redacted`), and the scratch folder goes. A call that prints over
 * `CALL_BYTES`, or would take the log over `TOTAL_BYTES`, fails closed, as
 * does a recording of a secrets run that holds one of its values in any
 * form (`MAIA_BENCH_SECRET_VALUES`), or whose file of values is
 * unreadable.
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

/** The most one recorded call may print, stdout and stderr together. */
const CALL_BYTES = 1024 * 1024;
/** The most one recording's log may hold. */
const TOTAL_BYTES = 4 * 1024 * 1024;

/** Keys whose values are credentials or proofs, whatever they hold. */
const SECRET_KEY =
  /authorization|bearer|cookie|credential|password|proof|secret|token|api_?key/iu;
/** A bearer value. */
const BEARER_TEXT = /(?<=\bBearer )[\w.~+/=-]+/gu;
/** A run of 32 or more base64url characters: a token when it mixes cases and digits. */
const RUN_TEXT = /[\w-]{32,}/gu;
/** @param {string} run */
const isTokenShaped = (run) =>
  /[a-z]/u.test(run) && /[A-Z]/u.test(run) && /\d/u.test(run);
/** A run's scratch tree under the temporary folder. */
const ROOT_TEXT = new RegExp(
  `${tmpdir().replaceAll(/[$()*+.?[\\\]^{|}]/gu, String.raw`\$&`)}/maia-[^\\s'"/]+`,
  "gu",
);

/** A plainly fake secret value, as the secrets stories make one: `fake-<kind>-<18 hex>`. */
const FAKE_VALUE = /fake-[a-z]+-[\da-f]{18}/gu;

/**
 * `text` with each plainly fake secret value a story sent replaced by
 * `[secret]`, before a recording, a reason or an artifact holds it.
 * @param {string} text
 */
export const withoutFakeValues = (text) =>
  text.replaceAll(FAKE_VALUE, "[secret]");

/** This process's home folder and host, as a recording must not name them. */
const HERE = { home: variable("HOME"), host: hostname() };

/**
 * `text` without a plainly fake secret value, a token-shaped value, a
 * scratch root, the home folder or this host's name.
 * @param {string} text @param {Readonly<{ home: string | undefined; host: string }>} here
 */
const redactedText = (text, { home, host }) => {
  const rooted = withoutFakeValues(text)
    .replaceAll(BEARER_TEXT, "<redacted>")
    .replaceAll(RUN_TEXT, (run) => (isTokenShaped(run) ? "<redacted>" : run))
    .replaceAll(ROOT_TEXT, "<root>");
  const homeless =
    home === undefined || home === ""
      ? rooted
      : rooted.replaceAll(home, "$HOME");
  return host === "" ? homeless : homeless.replaceAll(host, "<host>");
};

/**
 * `value` as a public artifact may hold it: a credential or proof key's
 * value and `hostName` replaced, and every string redacted
 * (`redactedText`).
 * @param {unknown} value @param {Readonly<{ home: string | undefined; host: string }>} [here]
 * @returns {unknown}
 */
export const redacted = (value, here = HERE) => {
  if (typeof value === "string") return redactedText(value, here);
  if (Array.isArray(value)) return value.map((each) => redacted(each, here));
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, each]) => {
      if (key === "hostName") return [key, "<host>"];
      if (SECRET_KEY.test(key) && each !== null && typeof each !== "object")
        return [key, "<redacted>"];
      return [key, redacted(each, here)];
    }),
  );
};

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
  ).find((each) => !existsSync(join(records, `${each}.json`)));
  if (name === undefined)
    throw new Error(`${records} holds a thousand recordings of ${story}`);
  return name;
};

/**
 * The values a secrets run sent, from its file of values, or none when the
 * run names no file; an unreadable file throws, so the recorder saves nothing.
 * @param {string | undefined} path @returns {ReadonlyArray<string>}
 */
export const sentValues = (path) => {
  if (path === undefined) return [];
  try {
    /** @type {Record<string, unknown>} */
    const byName = JSON.parse(readFileSync(path, "utf8"));
    return Object.values(byName).map(String);
  } catch {
    throw new Error("the run's values cannot be read; nothing was recorded");
  }
};

/**
 * Writes `<name>.json`, redacted: the runner's record that `environment`
 * names (`MAIA_BENCH_EXPECTED`), if any, and the replies the log holds;
 * never one that holds a value the run sent in any form (`sentValues`).
 * @param {Environment} environment @param {string} log @param {string} target
 */
const saveRecording = (environment, log, target) => {
  const expected = environment.MAIA_BENCH_EXPECTED;
  const values = sentValues(environment.MAIA_BENCH_SECRET_VALUES);
  /** @type {unknown} */
  const record =
    expected === undefined
      ? undefined
      : JSON.parse(readFileSync(expected, "utf8"));
  const recording = redacted({ record, world: worldOf(callsIn(log)) });
  const text = `${JSON.stringify(recording, undefined, 2)}\n`;
  if (values.length > 0 && valueHolds(recording, formsOf(values)))
    throw new Error(
      "the recording holds a secret's value; nothing was recorded",
    );
  writeFileSync(target, text);
};

/**
 * A private scratch folder holding the recorder's CLI (`shim`), a script
 * that runs this program, and its empty call log.
 */
const scratchCli = () => {
  const scratch = mkdtempSync(join(tmpdir(), "maia-record-"));
  const [shim, log] = [join(scratch, "maia"), join(scratch, "calls.log")];
  writeFileSync(
    shim,
    `#!/bin/sh\nexec "${process.execPath}" "${fileURLToPath(import.meta.url)}" "$@"\n`,
    { mode: 0o700 },
  );
  writeFileSync(log, "", { mode: 0o600 });
  return { log, scratch, shim };
};

/**
 * When `records` names a folder, the environment that makes a verifier's
 * CLI this recorder, and a `save` that writes the recording after it, or,
 * given `false`, writes none; otherwise `environment` unchanged and no
 * `save`. `records` is `MAIA_BENCH_RECORDS`, of `environment` or else of
 * this process, unless a caller names one.
 * @param {Readonly<{ environment: Environment; records?: string | undefined; story: string }>} options
 * @returns {{ environment: Environment; save?: (keep?: boolean) => void }}
 */
export const recorded = ({
  environment,
  records = environment.MAIA_BENCH_RECORDS ?? variable("MAIA_BENCH_RECORDS"),
  story,
}) => {
  if (records === undefined || records === "") return { environment };
  mkdirSync(records, { recursive: true });
  const target = join(records, `${freeName(records, story)}.json`);
  const { log, scratch, shim } = scratchCli();
  return {
    environment: {
      ...environment,
      ["MAIA_BENCH_CLI"]: shim,
      ["MAIA_BENCH_RECORD_CLI"]: environment.MAIA_BENCH_CLI ?? "maia",
      ["MAIA_BENCH_RECORD_LOG"]: log,
    },
    save: (keep = true) => {
      try {
        if (keep) saveRecording(environment, log, target);
      } finally {
        rmSync(scratch, { force: true, recursive: true });
      }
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

/** Fails the call closed: says why on stderr, prints and logs nothing else. @param {string} reason */
const refuse = (reason) => {
  process.stderr.write(`record-cli: ${reason}; nothing was recorded\n`);
  process.exitCode = 1;
};

/** The recorder itself: runs the CLI it stands in for and logs the call. */
const recordCall = () => {
  const arguments_ = process.argv.slice(2);
  const shown = `maia ${arguments_.filter((each) => each !== "--json").join(" ")}`;
  const ran = spawnSync(
    variable("MAIA_BENCH_RECORD_CLI") ?? "maia",
    arguments_,
    { encoding: "utf8", input: inputOf(), maxBuffer: CALL_BYTES },
  );
  const printed = Buffer.byteLength(`${ran.stdout}${ran.stderr}`);
  if (ran.error !== undefined || printed > CALL_BYTES) {
    refuse(`\`${shown}\` printed over 1 MiB, or failed to run`);
    return;
  }
  const log = variable("MAIA_BENCH_RECORD_LOG") ?? "";
  const line = `${JSON.stringify({ arguments: arguments_, status: ran.status, stderr: ran.stderr, stdout: ran.stdout })}\n`;
  if (statSync(log).size + Buffer.byteLength(line) > TOTAL_BYTES) {
    refuse(`\`${shown}\`: the recording would pass 4 MiB`);
    return;
  }
  appendFileSync(log, line);
  process.stdout.write(ran.stdout);
  process.stderr.write(ran.stderr);
  process.exitCode = ran.status ?? 1;
};

if (isDirectRun(import.meta.url)) recordCall();
