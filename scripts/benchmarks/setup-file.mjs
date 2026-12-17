import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

import {
  cli,
  configure,
  forget,
  HOST_AUTHORITY,
  LOAD_LIMIT_OFF,
  runProgram,
  sandboxFixture,
  signalNode,
  startDocumented,
  tearDown,
  TEST_MODE,
} from "./measure-node.mjs";
import { at, StoryFailure } from "./onboarding-drive.mjs";
import { nodeOrigin } from "./team-roles.mjs";
import { runVerifier, verifiedRuns } from "./verified-story.mjs";

/**
 * The setup-file story, on a fresh root whose Node was never set up: `maia
 * setup --config <file>` refuses each bad file before it asks the Node
 * anything, never repeating a value of the file; it refuses to run
 * unattended without a confirmation flag; its plan digest follows the
 * command ID; it plans no Project outside a Git repository or under
 * `--no-project`; it refuses a piped plan that does not match the options,
 * the file or the machine; it applies a file with `--yes`, finds a second
 * run already done, names a listed CLI that needs a person, and refuses a
 * reader pairing and a stopped Node. The story's verifier then reads the
 * Node and the record of the run (`MAIA_BENCH_EXPECTED`).
 *
 * @typedef {import("./measure-node.mjs").Guarded} Guarded
 * @typedef {import("./measure-node.mjs").RunningNode} RunningNode
 * @typedef {Readonly<{ code: number | null; error?: unknown; ok?: unknown; output: string }>} Exit a command's exit code, everything it printed, and the `ok` and `error` of the JSON body it printed, if any
 * @typedef {Readonly<{ cwd?: string; file: string; flags: ReadonlyArray<string>; input?: string; node?: string }>} SetupCall one setup's file and options, the folder it runs in when not the repository, its standard input and the paired Node it names
 * @typedef {Readonly<{ flags: ReadonlyArray<string>; name: string; path: string }>} BadFile
 * @typedef {Readonly<{ bad: ReadonlyArray<BadFile>; good: string; other: string; person: string }>} Files the setup files: the good one, one with other choices, one naming `claude-code` alone, and each bad one
 * @typedef {Readonly<{ connections: number; projects: number }>} Count
 * @typedef {Readonly<{ digest: unknown; noProject: unknown; project: unknown; steps: ReadonlyArray<unknown> }>} PlanRecord
 * @typedef {Readonly<{ plan: unknown; stdout: string }>} Preview a dry run's plan and its standard output
 */

const STORY = "setup-file";
/** A plainly fake value, made of fixed words. */
const PLANTED = ["fake", "planted", "value"].join("-");
/** The Session slots the setup file asks for; an account gets 2 by default. */
const SLOTS = 3;
/** The pairing name the reader's credential takes in the CLI's profile. */
const READER = "rdr";
/** The options of a run that confirms at once, with no person. */
const AT_ONCE = ["--non-interactive", "--yes"];
/** A file whose unknown key holds the planted value. */
const UNKNOWN_KEY = `{"version":1,"executors":["codex-cli"],"fake_unknown_key":"${PLANTED}"}`;

/**
 * Each bad file: its name in the record, its content (a folder holding
 * the planted value when `undefined`), and any option beside it. A key
 * written twice keeps its last value, as JSON does, so the planted value
 * rides in a file whose one fault is that last value.
 */
const BAD_FILES = /** @type {const} */ ([
  ["folder", undefined, []],
  ["tooBig", JSON.stringify({ ["fake_unknown_key"]: PLANTED.repeat(600) }), []],
  ["notJson", `${PLANTED} {`, []],
  ["unknownKey", UNKNOWN_KEY, []],
  [
    "version",
    `{"version":"${PLANTED}","version":2,"executors":["codex-cli"]}`,
    [],
  ],
  ["executor", `{"version":1,"executors":["${PLANTED}"]}`, []],
  [
    "maxSessions",
    `{"version":1,"executors":["codex-cli"],"maxSessions":"${PLANTED}","maxSessions":65}`,
    [],
  ],
  ["withMaxSessions", UNKNOWN_KEY, ["--max-sessions", String(SLOTS)]],
]);

/** The exit of a run: `ok` and `error` from its JSON body. @param {Readonly<{ code: number | null; stderr: string; stdout: string }>} run @param {unknown} [body] @returns {Exit} */
const exitOf = ({ code, stderr, stdout }, body) => ({
  code,
  error: at(body, ["error"]),
  ok: at(body, ["ok"]),
  output: `${stdout}${stderr}`,
});

/**
 * `maia --json setup --config <file>` with `flags`, from the fixture's
 * repository or `cwd`, and `input` on its standard input when given.
 * Resolves with its JSON body (from whichever stream held it), its exit
 * (`exitOf`) and its standard output.
 * @param {Guarded} fixture @param {SetupCall} call
 */
const setupRun = async (fixture, { cwd, file, flags, input, node }) => {
  const paired = node === undefined ? [] : ["--node", node];
  const run = await runProgram(
    cwd === undefined ? fixture : { ...fixture, repository: cwd },
    ["maia", ...paired, "--json", "setup", "--config", file, ...flags],
    { input },
  );
  const json = [run.stdout, run.stderr].find((text) =>
    text.trim().startsWith("{"),
  );
  /** @type {unknown} */
  const body = json === undefined ? undefined : JSON.parse(json);
  return { body, exit: exitOf(run, body), stdout: run.stdout };
};

/** A dry run's plan, or a failure naming the command. @param {Guarded} fixture @param {SetupCall} call @returns {Promise<Preview>} */
const planOf = async (fixture, call) => {
  const flags = [...call.flags, "--dry-run"];
  const previewed = await setupRun(fixture, { ...call, flags });
  const plan = at(previewed.body, ["result", "result", "plan"]);
  if (previewed.exit.code !== 0 || typeof at(plan, ["digest"]) !== "string")
    throw new StoryFailure(
      `maia setup --config --dry-run gave no plan: ${previewed.exit.output.slice(-400)}`,
    );
  return { plan, stdout: previewed.stdout };
};

/** What a plan records: its digest, its steps' kinds, its Project's name and why it has none. @param {unknown} plan @returns {PlanRecord} */
const planRecord = (plan) => {
  const steps = at(plan, ["steps"]);
  return {
    digest: at(plan, ["digest"]),
    noProject: at(plan, ["noProject"]),
    project: at(plan, ["project", "name"]),
    steps: Array.isArray(steps) ? steps.map((step) => at(step, ["step"])) : [],
  };
};

/** The count of items a list command names. @param {Guarded} fixture @param {ReadonlyArray<string>} list */
const countOf = async (fixture, list) => {
  const listed = await cli(fixture, list);
  const items = at(listed, ["items"]);
  return Array.isArray(items) ? items.length : -1;
};

/** The accounts and Projects the Node holds. @param {Guarded} fixture @returns {Promise<Count>} */
const created = async (fixture) => ({
  connections: await countOf(fixture, ["connection", "list"]),
  projects: await countOf(fixture, ["project", "list"]),
});

/** The IDs of every receipt the Node holds, on one page. @param {Guarded} fixture */
const receiptIds = async (fixture) => {
  const listed = await cli(fixture, ["receipt", "list", "--limit", "32"]);
  const items = at(listed, ["items"]);
  if (!Array.isArray(items) || at(listed, ["nextCursor"]) !== undefined)
    throw new Error("the Node's receipts do not fit on one page");
  return items.map((item) => at(item, ["receiptId"]));
};

/** Writes each bad file in `folder`. @param {string} folder @returns {Promise<BadFile[]>} */
const writeBad = async (folder) => {
  await mkdir(join(folder, "folder"), { recursive: true });
  await writeFile(join(folder, "folder", "setup.json"), PLANTED);
  return Promise.all(
    BAD_FILES.map(async ([name, content, flags]) => {
      const path = join(folder, content === undefined ? name : `${name}.json`);
      if (content !== undefined) await writeFile(path, content);
      return { flags, name, path };
    }),
  );
};

/** Writes the setup files under the root. @param {string} root @returns {Promise<Files>} */
const writeFiles = async (root) => {
  const folder = join(root, "setup-files");
  const bad = await writeBad(folder);
  /** @type {(name: string, choices: object) => Promise<string>} */
  const written = async (name, choices) => {
    const path = join(folder, `${name}.json`);
    await writeFile(path, JSON.stringify({ ...choices, version: 1 }));
    return path;
  };
  const codex = ["codex-cli"];
  return {
    bad,
    good: await written("good", { executors: codex, maxSessions: SLOTS }),
    other: await written("other", { executors: codex, maxSessions: SLOTS + 1 }),
    person: await written("person", { executors: ["claude-code"] }),
  };
};

/**
 * Before the Node first starts: each bad file, then the good one, which
 * no Node answers.
 * @param {Guarded} fixture @param {Files} files
 */
const beforeStart = async (fixture, { bad, good }) => {
  /** @type {Record<string, Exit>} */
  const refused = {};
  await bad.reduce(async (previous, { flags, name, path }) => {
    await previous;
    const { exit } = await setupRun(fixture, {
      file: path,
      flags: [...flags, "--dry-run"],
    });
    refused[name] = exit;
  }, Promise.resolve());
  const noNode = await setupRun(fixture, { file: good, flags: ["--dry-run"] });
  return { ...refused, noNode: noNode.exit };
};

/**
 * On the running Node, before any setup: three previews with two command
 * IDs, one from a folder outside any Git repository and one under
 * `--no-project`.
 * @param {Guarded} fixture @param {string} good
 */
const previews = async (fixture, good) => {
  const ids = ["setup-file-a", "setup-file-a", "setup-file-b"];
  const byId = await ids.reduce(
    async (/** @type {Promise<Preview[]>} */ done, id) => [
      ...(await done),
      await planOf(fixture, { file: good, flags: ["--command-id", id] }),
    ],
    Promise.resolve([]),
  );
  const cwd = join(fixture.root, "outside");
  await mkdir(cwd);
  const outside = await planOf(fixture, { cwd, file: good, flags: [] });
  const flags = ["--no-project"];
  const optedOut = await planOf(fixture, { file: good, flags });
  return { byId, optedOut, outside };
};

/**
 * On the running Node, before any setup: the unattended run without a
 * confirmation flag, the previews (`previews`), and the first preview
 * piped back under `--no-project` and with other choices, counting the
 * accounts and Projects after each refusal.
 * @param {Guarded} fixture @param {Files} files
 */
const beforeSetup = async (fixture, { good, other }) => {
  const flags = ["--non-interactive"];
  const unattended = await setupRun(fixture, { file: good, flags });
  const afterUnattended = await created(fixture);
  const { byId, optedOut, outside } = await previews(fixture, good);
  const input = byId[0]?.stdout ?? "";
  const confirm = ["--confirm-stdin"];
  const noProject = { file: good, flags: [...confirm, "--no-project"], input };
  const underNoProject = await setupRun(fixture, noProject);
  const afterNoProject = await created(fixture);
  const changed = await setupRun(fixture, {
    file: other,
    flags: confirm,
    input,
  });
  const afterChanged = await created(fixture);
  return {
    counts: { afterChanged, afterNoProject, afterUnattended },
    digests: byId.map(({ plan }) => at(plan, ["digest"])),
    optedOut: planRecord(optedOut.plan),
    outside: planRecord(outside.plan),
    previewed: planRecord(byId[0]?.plan),
    refused: {
      changedChoices: changed.exit,
      projectUnderNoProject: underNoProject.exit,
      unattended: unattended.exit,
    },
  };
};

/**
 * A preview under `--no-project`, then `--yes` with another command ID,
 * which sets up the machine and the Project, then that preview piped back,
 * which the machine no longer matches; the accounts and Projects are
 * counted around the refusal. A preview with a Project step would meet
 * the CLI's own Project check first (exit 64), not the Node's.
 * @param {Guarded} fixture @param {string} good
 */
const machineChange = async (fixture, good) => {
  const flags = ["--no-project"];
  const stale = await planOf(fixture, { file: good, flags });
  const applied = await setupRun(fixture, { file: good, flags: AT_ONCE });
  if (applied.exit.code !== 0)
    throw new StoryFailure(
      `maia setup --non-interactive --config --yes exited ${String(applied.exit.code)}: ${applied.exit.output.slice(-400)}`,
    );
  const beforeMachine = await created(fixture);
  const confirm = { file: good, flags: ["--confirm-stdin", ...flags] };
  const refused = await setupRun(fixture, { ...confirm, input: stale.stdout });
  const afterMachine = await created(fixture);
  const project = ["result", "result", "project", "projectId"];
  return {
    applied: { code: applied.exit.code, project: at(applied.body, project) },
    counts: { afterMachine, beforeMachine },
    machineChanged: refused.exit,
  };
};

/**
 * The applied run again, as a person reads it, between two reads of the
 * receipts.
 * @param {Guarded} fixture @param {string} good
 */
const repeated = async (fixture, good) => {
  const before = await receiptIds(fixture);
  const again = await runProgram(fixture, [
    "maia",
    "setup",
    "--config",
    good,
    ...AT_ONCE,
  ]);
  const after = await receiptIds(fixture);
  return { after, before, code: again.code, output: exitOf(again).output };
};

/**
 * Pairs the CLI's profile with its own Node as a reader over loopback,
 * the way a client on another machine pairs, under the name `READER`.
 * @param {Guarded} fixture
 */
const pairReader = async (fixture) => {
  const role = ["--role", "reader", "--yes"];
  const code = at(await cli(fixture, ["node", "pair", ...role]), ["code"]);
  if (typeof code !== "string")
    throw new StoryFailure("maia node pair --role reader printed no code");
  const redeem = ["node", "pair", "redeem", nodeOrigin(fixture.root)];
  const names = ["--client", STORY, "--name", READER, "--code-stdin"];
  await cli(fixture, [...redeem, ...names], `${code}\n`);
};

/**
 * Runs the setup through a reader pairing (`pairReader`); `status` is the
 * reader's own read, which shows that the pairing works.
 * @param {Guarded} fixture @param {string} good
 */
const asReader = async (fixture, good) => {
  await pairReader(fixture);
  const status = await runProgram(fixture, [
    "maia",
    "--node",
    READER,
    "--json",
    "node",
    "status",
  ]);
  const call = { file: good, flags: AT_ONCE, node: READER };
  const refused = await setupRun(fixture, call);
  return { refused: refused.exit, status: status.code };
};

/**
 * Stops the Node with SIGTERM, runs the setup against it, then starts it
 * again for the verifier, keeping it in `state` so a failure can stop it.
 * @param {Guarded} fixture @param {{ node?: RunningNode }} state @param {string} good
 */
const whileStopped = async (fixture, state, good) => {
  const { node } = state;
  if (node !== undefined) {
    state.node = undefined;
    await signalNode(node, "SIGTERM");
    forget(fixture, node.pid);
  }
  const stopped = await setupRun(fixture, { file: good, flags: AT_ONCE });
  state.node = await startDocumented(fixture);
  return stopped.exit;
};

/**
 * The run's steps after the first start: before setup (`beforeSetup`), the
 * apply and the machine it changes (`machineChange`), the repeat
 * (`repeated`), the listed CLI that needs a person, the reader
 * (`asReader`) and the stopped Node (`whileStopped`); resolves with what
 * the record holds of them.
 * @param {Guarded} fixture @param {{ node?: RunningNode }} state @param {Files} files
 */
const onTheNode = async (fixture, state, files) => {
  const planned = await beforeSetup(fixture, files);
  const changed = await machineChange(fixture, files.good);
  const repeat = await repeated(fixture, files.good);
  const call = { file: files.person, flags: AT_ONCE };
  const person = await setupRun(fixture, call);
  const reader = await asReader(fixture, files.good);
  const stopped = await whileStopped(fixture, state, files.good);
  const { counts, refused, ...plans } = planned;
  return {
    ...plans,
    applied: changed.applied,
    counts: { ...counts, ...changed.counts },
    readerStatus: reader.status,
    refused: {
      ...refused,
      machineChanged: changed.machineChanged,
      needsPerson: person.exit,
      reader: reader.refused,
      stopped,
    },
    repeat,
  };
};

/**
 * The steps of one run: the bad files before the Node first starts
 * (`beforeStart`), then the steps on it (`onTheNode`). Resolves with the
 * record the verifier reads, keeping the running Node in `state` so a
 * failure can stop it.
 * @param {Guarded} fixture @param {{ node?: RunningNode }} state
 */
const fileSteps = async (fixture, state) => {
  const files = await writeFiles(fixture.root);
  const early = await beforeStart(fixture, files);
  state.node = await startDocumented(fixture);
  const { refused, ...steps } = await onTheNode(fixture, state, files);
  const record = join(fixture.root, "setup-file-run.json");
  const run = { ...steps, planted: PLANTED, slots: SLOTS };
  await writeFile(
    record,
    JSON.stringify({ ...run, refused: { ...early, ...refused } }),
  );
  return record;
};

/**
 * One run on a fresh root whose Node was never set up (`fileSteps`), then
 * the verifier. The published packages run a default Node, the runtime
 * folder aside; this checkout's build keeps the fixture's settings.
 * Resolves with the milliseconds from the first setup command to the
 * verifier's pass.
 * @param {import("./measure.mjs").Options["product"]} product
 * @returns {Promise<{ ms: number; settings: ReadonlyArray<string> }>}
 */
const fileOnce = async (product) => {
  const fixture = await sandboxFixture(product);
  /** @type {{ node?: RunningNode }} */
  const state = {};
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
    const record = await fileSteps(fixture, state);
    await runVerifier(fixture, STORY, { ["MAIA_BENCH_EXPECTED"]: record });
    return { ms: Date.now() - began, settings };
  } finally {
    await tearDown(fixture, state.node);
  }
};

/** The setup-file KPI: `runs` runs, each on its own fresh root (`fileOnce`). */
export const setupFile = verifiedRuns(
  {
    note: "each run is a fresh root whose Node was never set up; maia setup --config refuses eight bad files before any Node runs, an unattended run without a confirmation flag, a piped plan under --no-project, with other choices, and after the machine changed, a reader pairing and a stopped Node; it plans by command ID, outside a Git repository and under --no-project, applies with --yes, finds a second run already done and names a listed CLI that needs a person; the clock runs from the first setup command to the verifier's pass",
    series: "file",
    story: STORY,
  },
  fileOnce,
);
