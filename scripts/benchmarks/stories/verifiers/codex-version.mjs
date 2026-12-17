import { readFileSync } from "node:fs";

import { environment, expect, read, unsupported, verify } from "../verify.mjs";

/**
 * What the runner recorded (`MAIA_BENCH_EXPECTED`, a JSON file): what
 * `maia integration plan codex` printed against each stand-in Codex it put
 * first on the Node's PATH, the status of the Codex integration after the
 * refused plans, and, for the Codex whose `--version` never answers, how
 * long the plan took and what became of it. The verifier checks the plan
 * refuses a Codex older than 0.153.0 and a Codex whose `--version` gives no
 * version Maia can read (#600), a version past the bound every Codex
 * version Maia stores or shows keeps, and a Codex file that changed while
 * `--version` ran (#610), each with its own code and words, nothing on
 * standard output, and nothing the stand-in printed; that it ends a Codex
 * that never answers within the reader's deadline; that it still plans the
 * original stand-in; and that it leaves the Codex integration unapproved,
 * which it reads again.
 * @typedef {Readonly<{ code?: unknown; elapsedMs?: unknown; hung?: unknown; stderr?: unknown; stdout?: unknown }>} Printed
 * @typedef {Readonly<{ bare?: Printed; control?: Printed; core?: Printed; digits?: Printed; long?: Printed; old?: Printed; planted?: unknown; silent?: Printed; swapped?: Printed; unapproved?: Printed }>} Run
 * @typedef {"bare" | "core" | "digits" | "long" | "old" | "silent" | "swapped"} Key
 * @typedef {Readonly<{ code: string; echoed?: string; exit: number; key: Key; what: string; words: string }>} Refusal a refused plan: the error code and exit it must give, the words its message holds, and what the stand-in printed as its version, which the plan must never print
 * @typedef {Readonly<{ error?: Readonly<{ code?: unknown; message?: unknown }>; ok?: unknown; result?: Readonly<{ result?: Reading } & Reading> }>} Body
 * @typedef {Readonly<{ items?: ReadonlyArray<Readonly<{ reason?: unknown }>>; plan?: Readonly<{ planId?: unknown }> }>} Reading
 */

/** `EXIT_SOFTWARE` of the CLI's `output.ts`: where a refusal outside its named sets exits. */
const EXIT_REFUSED = 70;
/** `EXIT_DATA_NOT_FOUND` of the CLI's `output.ts`: where `resource_not_found` exits. */
const EXIT_NOT_FOUND = 66;

/**
 * The longest a refusal of the Codex that never answers may take: the
 * reader's deadline (`DEFAULT_TIMEOUT` of `vendor-cli.ts`), the half second
 * it waits before the hard kill (`forceKillAfter`) and a margin for the
 * CLI's start, the Node's other steps of a plan and a busy host. The sum
 * stays under the 15 s the SDK gives a plan (`deadlines.ts`), so a plan
 * that waited for the Codex to answer, or for that deadline, fails.
 */
const DEADLINE_MS = 3000;
const KILL_GRACE_MS = 500;
const MARGIN_MS = 6500;
const BOUND_MS = DEADLINE_MS + KILL_GRACE_MS + MARGIN_MS;

const NO_VERSION = "Codex reported no version Maia can read";
const SILENT = "a Codex whose --version never answers";
const INVALID = { code: "configuration_invalid", exit: EXIT_REFUSED };

/**
 * Each Codex whose version is past the bound of `isBoundedVersion` in the
 * Node's `semver.ts` (#610): its run, how a failure names it, and the part
 * past the bound. A Node without the bound reads each as a version from
 * 0.153.0 up and plans it.
 * @type {ReadonlyArray<readonly ["core" | "digits" | "long", string, string]>}
 */
const UNBOUNDED = [
  [
    "digits",
    "a Codex that reports codex-cli 0.153.0+<24 digits>",
    "012345678901234567890123",
  ],
  ["core", "a Codex that reports codex-cli 100000.0.0", "100000"],
  [
    "long",
    "a Codex that reports codex-cli 0.153.1-<17 letters>",
    "abcdefghijklmnopq",
  ],
];

/**
 * Each Codex the plan must refuse. The last rewrites its own file while
 * `--version` runs, then reports a supported version: the plan inspects
 * the file again after `--version` (`inspectResolvedCodex` of the Node's
 * `application.ts`, #610) and refuses one that changed as an unavailable
 * target, where a Node without the recheck plans it.
 * @type {ReadonlyArray<Refusal>}
 */
const REFUSED = [
  {
    ...INVALID,
    echoed: "0.0.1",
    key: "old",
    what: "a Codex that reports codex-cli 0.0.1",
    words: "older than 0.153.0",
  },
  { ...INVALID, key: "silent", what: SILENT, words: NO_VERSION },
  {
    ...INVALID,
    echoed: "0.200.0",
    key: "bare",
    what: "a Codex whose --version prints a bare 0.200.0 after an update notice",
    words: NO_VERSION,
  },
  ...UNBOUNDED.map(([key, what, part]) => ({
    ...INVALID,
    echoed: part,
    key,
    what,
    words: NO_VERSION,
  })),
  {
    code: "resource_not_found",
    echoed: "0.170.0",
    exit: EXIT_NOT_FOUND,
    key: "swapped",
    what: "a Codex whose --version rewrites its own file",
    words: "Codex integration target is unavailable",
  },
];

/** The runner's record. @returns {Run} */
const recorded = () => {
  const path = environment("MAIA_BENCH_EXPECTED");
  if (path === undefined) unsupported("the runner recorded no plans");
  const run = /** @type {Run} */ (JSON.parse(readFileSync(path, "utf8")));
  return run;
};

/** A CLI body, or nothing when the text holds none. @param {unknown} text @returns {Body | undefined} */
const bodyOf = (text) => {
  try {
    const body = /** @type {Body} */ (JSON.parse(String(text)));
    return body;
  } catch {
    return;
  }
};

/** What a CLI body reports: its result, inside the command's own. @param {Body | undefined} body @returns {Reading | undefined} */
const readingOf = (body) => body?.result?.result ?? body?.result;

/** The run the record holds of a plan. @param {Printed | undefined} printed @param {string} what @returns {Printed} */
const runOf = (printed, what) => {
  expect(
    printed !== undefined,
    `the record holds no run of the plan of ${what}`,
  );
  return printed;
};

/** A refusal on standard error: ok false, its error code and its own words. @param {Printed} printed @param {Refusal} refusal */
const expectRefusal = (printed, { code, what, words }) => {
  const body = bodyOf(printed.stderr);
  expect(
    body?.ok === false,
    `the plan of ${what} printed no refusal on standard error (ok is not false)`,
  );
  expect(
    body.error?.code === code,
    `the plan of ${what} refused with ${String(body.error?.code)}, not ${code}`,
  );
  const message = String(body.error.message);
  expect(
    message.includes(words),
    `the plan of ${what} refused with "${message}", which does not say "${words}"`,
  );
};

/** A refusal prints nothing on standard output, which the record holds. @param {Printed} printed @param {string} what */
const expectNoOutput = (printed, what) => {
  expect(
    typeof printed.stdout === "string",
    `the record holds no standard output of the plan of ${what}`,
  );
  expect(
    printed.stdout === "",
    `the plan of ${what} printed ${JSON.stringify(printed.stdout)} on standard output, where a refusal prints nothing`,
  );
};

/** The plan refused one Codex as the source says, and printed nothing the stand-in printed. @param {Run} run @param {Refusal} refusal */
const checkRefusal = (run, refusal) => {
  const { code, echoed, exit, key, what } = refusal;
  const printed = runOf(run[key], what);
  expect(
    printed.code !== 0,
    `the plan approved ${what} (exit 0), not refused with ${code}`,
  );
  expect(
    printed.code === exit,
    `the plan of ${what} exited ${String(printed.code)}, not ${String(exit)}`,
  );
  expectNoOutput(printed, what);
  expectRefusal(printed, refusal);
  const errors = String(printed.stderr);
  expect(
    !errors.includes(String(run.planted)),
    `the plan of ${what} printed the value the stand-in planted in its own output`,
  );
  expect(
    echoed === undefined || !errors.includes(echoed),
    `the plan of ${what} printed ${String(echoed)}, which the stand-in printed as its version`,
  );
};

/** The plan of the Codex that never answers refused within the bound, and its process ended. @param {Run} run */
const checkHung = (run) => {
  const { elapsedMs, hung } = run.silent ?? {};
  expect(
    typeof elapsedMs === "number" && elapsedMs > 0,
    `the record holds no positive number of milliseconds for the plan of ${SILENT}`,
  );
  expect(
    elapsedMs < BOUND_MS,
    `the plan of ${SILENT} took ${String(elapsedMs)} ms to refuse, over the ${String(BOUND_MS)} ms its reader's deadline, hard kill and a margin allow`,
  );
  expect(hung !== "never started", `the plan never ran --version of ${SILENT}`);
  expect(
    hung !== "left running",
    `${SILENT} was still running 5 s after the plan refused it`,
  );
  expect(hung === "ended", `the record holds no state of ${SILENT}`);
};

/** A Codex integration that shows no approval. @param {unknown} reading the status the CLI printed, read as `Reading` @param {string} when */
const expectUnapproved = (reading, when) => {
  const reason = /** @type {Reading | undefined} */ (reading)?.items?.[0]
    ?.reason;
  expect(
    reason === "no_authorization",
    `maia integration status codex shows an approval ${when}, not no_authorization`,
  );
};

/** The status the runner read after the refused plans shows no approval. @param {Run} run */
const checkUnapproved = (run) => {
  const { unapproved } = run;
  expect(
    unapproved !== undefined,
    "the record holds no status read after the refused plans",
  );
  expect(
    unapproved.code === 0,
    `maia integration status codex exited ${String(unapproved.code)} after the refused plans`,
  );
  expectUnapproved(
    readingOf(bodyOf(unapproved.stdout)),
    "after the refused plans",
  );
};

/** The plan of the original stand-in Codex, restored, succeeds, so a refusal above comes from the version, not a broken fixture. @param {Run} run */
const checkControl = (run) => {
  const what = "the original stand-in Codex";
  const control = runOf(run.control, what);
  expect(
    control.code === 0,
    `the plan of ${what} exited ${String(control.code)}, not 0: a refusal above may come from the fixture, not the version`,
  );
  const planId = readingOf(bodyOf(control.stdout))?.plan?.planId;
  expect(
    typeof planId === "string" && planId !== "",
    `the plan of ${what} named no plan ID`,
  );
};

verify(import.meta.url, () => {
  const run = recorded();
  expect(
    typeof run.planted === "string" && run.planted !== "",
    "the record names no planted value",
  );
  REFUSED.forEach((refusal) => {
    checkRefusal(run, refusal);
  });
  checkHung(run);
  checkUnapproved(run);
  checkControl(run);
  expectUnapproved(
    read("integration", "status", "codex"),
    "at the end of the run",
  );
});
