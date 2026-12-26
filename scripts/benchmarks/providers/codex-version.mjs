import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import process from "node:process";
import { setTimeout as sleep } from "node:timers/promises";

import {
  configure,
  HOST_AUTHORITY,
  LOAD_LIMIT_OFF,
  runProgram,
  sandboxFixture,
  startDocumented,
  tearDown,
  TEST_MODE,
} from "../harness/measure-node.mjs";
import { runVerifier, verifiedRuns } from "../harness/verified-story.mjs";
import { onboardingCodex } from "../onboarding/drive.mjs";
import { redacted } from "../runs/record-cli.mjs";

/**
 * The codex-version story's runner, a partial proof of #600 and #610: it
 * proves the checks the plan makes, not those of a Session start or of
 * `maia connection detect`. On a default Node whose setup never ran,
 * `maia integration plan codex` plans seven stand-in Codex binaries the
 * runner puts first on the Node's PATH, one after the other, then the
 * original stand-in again. Each replacement answers `--version` alone
 * differently and every other call as the original does: a Codex that
 * reports `codex-cli 0.0.1`, one whose `--version` never answers, one that
 * prints an update notice and a bare version on no line of Codex's own,
 * three that report a version past #610's bound (`UNBOUNDED`), and one
 * that rewrites its own file while `--version` runs, then reports
 * `SWAPPED_VERSION`. Each prints a value the run plants.
 * The runner records what each plan printed, how long the silent
 * Codex's plan took and what became of its process, and the status of the
 * Codex integration after the refusals; the story's verifier then judges
 * that record (`MAIA_BENCH_EXPECTED`) and reads the status again. The
 * Node's setup never runs, because setup approves Codex; the status then
 * shows what the plans alone left.
 *
 * @typedef {import("../harness/measure-node.mjs").Guarded} Guarded
 * @typedef {"bare" | "core" | "digits" | "long" | "old" | "silent" | "swapped"} Name
 * @typedef {Readonly<{ code: number | null; stderr: string; stdout: string }>} Printed what one command printed, each stream scrubbed (`scrubbed`)
 */

const STORY = "codex-version";
/** A plainly fake value, made of fixed words, that each replacement prints. */
export const PLANTED = ["fake", "planted", "value"].join("-");
/** The file under the root where the silent stand-in names its process. */
export const HANG_PID = "codex-hang.pid";
/** How long the silent stand-in waits: past the reader's deadline and past the plan's own. */
const HANG_MS = 30_000;
/** How long after a plan the silent stand-in's process may still run before the runner ends it. */
const ENDED_MS = 5000;
/** The longest a command the runner starts may run before the runner ends it. */
const COMMAND_MS = 60_000;

/**
 * The versions past #610's bound (`isBoundedVersion` of the Node's
 * `semver.ts`) that each Codex reports, plainly fake: a build part of 24
 * digits, a core part of six digits, and a prerelease part of 17 letters.
 * Each is a whole SemVer 2.0.0 version from 0.153.0 up, so a Node without
 * the bound plans it.
 * @type {Readonly<Record<"digits" | "core" | "long", string>>}
 */
export const UNBOUNDED = {
  core: "100000.0.0",
  digits: "0.153.0+012345678901234567890123",
  long: "0.153.1-abcdefghijklmnopq",
};

/** The supported version the Codex that rewrites its own file reports. */
export const SWAPPED_VERSION = "0.170.0";
/** The line that Codex appends to its own file while `--version` runs. */
export const SWAP_LINE = "// rewritten while --version ran\n";

/** A `--version` that plants the value on standard error and reports `version` as Codex does. @param {string} version */
const reports = (version) =>
  `process.stderr.write(${JSON.stringify(`${PLANTED}\n`)});\nprocess.stdout.write(${JSON.stringify(`codex-cli ${version}\n`)});\nprocess.exit(0);`;

/** What each replacement's `--version` does, as source, given the root it runs under. @type {Readonly<Record<Name, (root: string) => string>>} */
const BRANCHES = {
  bare: () =>
    `process.stdout.write(${JSON.stringify(`A new Codex release is available: ${PLANTED}\n0.200.0\n`)});\nprocess.exit(0);`,
  core: () => reports(UNBOUNDED.core),
  digits: () => reports(UNBOUNDED.digits),
  long: () => reports(UNBOUNDED.long),
  old: () =>
    `process.stderr.write(${JSON.stringify(`${PLANTED}\n`)});\nprocess.stdout.write("codex-cli 0.0.1\\n");\nprocess.exit(0);`,
  silent: (root) =>
    [
      `process.stderr.write(${JSON.stringify(`${PLANTED}\n`)});`,
      `process.getBuiltinModule("node:fs").writeFileSync(${JSON.stringify(join(root, HANG_PID))}, String(process.pid));`,
      `Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ${String(HANG_MS)});`,
      "process.exit(0);",
    ].join("\n"),
  swapped: () =>
    [
      `process.getBuiltinModule("node:fs").appendFileSync(process.argv[1], ${JSON.stringify(SWAP_LINE)});`,
      reports(SWAPPED_VERSION),
    ].join("\n"),
};

/**
 * A replacement Codex: the original stand-in, with `--version` answered
 * first as `name` says. The original answers every other call.
 * @param {Name} name @param {string} root
 */
export const standIn = (name, root) =>
  `#!${process.execPath}\nif (process.argv[2] === "--version") {\n${BRANCHES[name](root)}\n}\n${onboardingCodex()}`;

/**
 * One stream as a record holds it, through `redacted`: JSON without the
 * values under a credential, proof or secret key, and any text, JSON or
 * not, without a bearer value, a token-shaped run, a scratch root, the
 * home folder or this host's name.
 * @param {string} text
 */
export const scrubbed = (text) => {
  try {
    return JSON.stringify(redacted(JSON.parse(text)));
  } catch {
    return String(redacted(text));
  }
};

/** @param {Readonly<{ code: number | null; stderr: string; stdout: string }>} exit @returns {Printed} */
const printedOf = ({ code, stderr, stdout }) => ({
  code,
  stderr: scrubbed(stderr),
  stdout: scrubbed(stdout),
});

/** The plan of Codex, and how long the CLI ran. @param {Guarded} fixture */
const planCodex = async (fixture) => {
  const began = performance.now();
  const exit = await runProgram(
    fixture,
    ["maia", "--json", "integration", "plan", "codex"],
    { deadline: COMMAND_MS },
  );
  return {
    elapsedMs: Math.round(performance.now() - began),
    printed: printedOf(exit),
  };
};

/** Whether a process still runs. @param {number} pid */
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/**
 * Whether a process has ended within `ms`.
 * @param {number} pid @param {number} ms @returns {Promise<boolean>}
 */
const endedWithin = async (pid, ms) => {
  if (!alive(pid)) return true;
  if (ms <= 0) return false;
  await sleep(100);
  return endedWithin(pid, ms - 100);
};

/**
 * What became of the silent stand-in after the plan: its process ended,
 * it still ran `ENDED_MS` later (and the runner ends it by its exact PID),
 * or the plan never ran it. The process is the one the stand-in named under
 * the root.
 * @param {string} root @returns {Promise<"ended" | "left running" | "never started">}
 */
const settled = async (root) => {
  const named = join(root, HANG_PID);
  const pid = existsSync(named) ? Number(await readFile(named, "utf8")) : 0;
  if (!(pid > 1)) return "never started";
  if (await endedWithin(pid, ENDED_MS)) return "ended";
  try {
    process.kill(pid, "SIGKILL");
  } catch {
    // The process has ended.
  }
  await endedWithin(pid, 2000);
  return "left running";
};

/** What `maia integration status codex` printed. @param {Guarded} fixture */
const codexStatus = async (fixture) =>
  printedOf(
    await runProgram(
      fixture,
      ["maia", "--json", "integration", "status", "codex"],
      { deadline: COMMAND_MS },
    ),
  );

/**
 * The plan of each Codex #610 refuses, one after the other, as `replaced`
 * writes it over the stand-in and plans it: the three past the bound, then
 * the one that rewrites its own file.
 * @param {(name: Name) => Promise<{ printed: Printed }>} replaced
 */
const plansOf610 = async (replaced) => {
  const core = await replaced("core");
  const digits = await replaced("digits");
  const long = await replaced("long");
  const swapped = await replaced("swapped");
  return {
    core: core.printed,
    digits: digits.printed,
    long: long.printed,
    swapped: swapped.printed,
  };
};

/**
 * The steps of one run on a Node never set up: each replacement planned in
 * turn, the status read, then the original stand-in planned again. The
 * Node resolves `codex` on its PATH at each plan, so a file written over
 * the stand-in is the next plan's Codex.
 * @param {Guarded} fixture
 */
const steps = async (fixture) => {
  const codex = join(fixture.root, "bin", "codex");
  const original = await readFile(codex, "utf8");
  await startDocumented(fixture);
  /** @param {Name} name */
  const replaced = async (name) => {
    await writeFile(codex, standIn(name, fixture.root), { mode: 0o700 });
    return planCodex(fixture);
  };
  const old = await replaced("old");
  const silent = await replaced("silent");
  const hung = await settled(fixture.root);
  const bare = await replaced("bare");
  const of610 = await plansOf610(replaced);
  const unapproved = await codexStatus(fixture);
  await writeFile(codex, original, { mode: 0o700 });
  const control = await planCodex(fixture);
  return {
    bare: bare.printed,
    control: control.printed,
    ...of610,
    old: old.printed,
    planted: PLANTED,
    silent: { ...silent.printed, elapsedMs: silent.elapsedMs, hung },
    unapproved,
  };
};

/**
 * One run on a fresh root (`steps`), then the verifier. The published
 * packages run a default Node, the runtime folder aside; this checkout's
 * build keeps the fixture's settings. Resolves with the milliseconds from
 * the Node's start to the verifier's pass, and each setting the Node ran
 * with beyond a user's default.
 * @param {import("../measure.mjs").Options["product"]} product
 * @returns {Promise<{ ms: number; settings: ReadonlyArray<string> }>}
 */
const once = async (product) => {
  const fixture = await sandboxFixture(product);
  try {
    const settings =
      product === undefined
        ? [LOAD_LIMIT_OFF, HOST_AUTHORITY, TEST_MODE]
        : await configure(fixture, true, {
            hostAuthority: false,
            loadLimitOff: false,
            wide: false,
          });
    const began = Date.now();
    const run = await steps(fixture);
    const record = join(fixture.root, `${STORY}-run.json`);
    await writeFile(record, JSON.stringify(run));
    await runVerifier(fixture, STORY, { ["MAIA_BENCH_EXPECTED"]: record });
    return { ms: Date.now() - began, settings };
  } finally {
    await tearDown(fixture);
  }
};

/** The codex-version KPI: `runs` runs, each on its own fresh root (`once`). */
export const codexVersion = verifiedRuns(
  {
    note: "each run is a fresh root's default Node whose setup never ran; maia integration plan codex plans a stand-in Codex that reports codex-cli 0.0.1, one whose --version never answers, one that prints an update notice and a bare version, three that report a version past the Node's bound (a 24-digit build part, a six-digit core part, a 17-letter prerelease part), and one that rewrites its own file while --version runs, each replacing the stand-in first on the PATH, and the original stand-in after them; each of the seven must be refused with its own code and words, in time, without printing on standard output or anything the stand-in printed, and leave the Codex integration unapproved; the clock runs from the Node's start to the verifier's pass",
    series: STORY,
    story: STORY,
  },
  once,
);
