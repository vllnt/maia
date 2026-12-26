import { Buffer } from "node:buffer";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import process from "node:process";

import {
  initializeFixtureRepository,
  runIsolatedGit,
} from "../../lib/process.mjs";
import { nodeRootFolder } from "../../lib/temporary-directory.mjs";
import {
  crowdedHost,
  execShim,
  guard,
  LOAD_LIMIT_OFF,
  messageOf,
  sandboxFixture,
  startNode,
  tearDown,
  TEST_MODE,
} from "../harness/measure-node.mjs";
import { runVerifier } from "../harness/verified-story.mjs";
import {
  at,
  CLI_BIN,
  cliCommand,
  killGroup,
  makeFixture,
  NO_LOAD_LIMIT,
  NODE_BIN,
  removeFolders,
  shimOf,
  StoryFailure,
  withinTime,
} from "../onboarding/drive.mjs";
import { load1, seriesOf } from "../runs/kpi-result.mjs";
import { assertSandboxed } from "../security/sandbox.mjs";

/**
 * The `provider-connect` KPI: how a new person connects Maia to each agent
 * CLI it supports. Each run starts a fresh Node on a fresh root, with a
 * fresh HOME and XDG folders, and finds the CLIs this machine has on the
 * caller's PATH. No CLI has a sign-in there, so the run reads no
 * credential: a harness whose check needs a sign-in says so and stops at
 * that step. Per
 * harness it runs the documented commands and records whether Maia
 * detected it, connected it (approved its executable) and verified it (a
 * `maia doctor --smoke` Session answered), the steps that need a person in
 * Maia's own words, and the milliseconds of each phase. A control run on
 * the stand-in Codex of the onboarding drive shows the signed-in path; its
 * rows say `standIn`.
 *
 * @typedef {import("../runs/kpi-result.mjs").Harness} Harness
 * @typedef {import("../runs/kpi-result.mjs").Series} Series
 * @typedef {import("../harness/measure-node.mjs").Guarded} Guarded
 * @typedef {import("../harness/measure-node.mjs").Product} Product
 * @typedef {Readonly<{ harness: string; integration: string; vendor: boolean }>} Spec one harness: its executor id, the id `maia integration` names it by, and whether `maia setup` sets it up
 * @typedef {Readonly<{ body: unknown; code: number | null; ms: number }>} Ran one CLI call: its exit status, its JSON body and its wall time
 * @typedef {Readonly<{ entries: Harness[]; settings: ReadonlyArray<string>; times: Map<string, number> }>} Run the rows, the settings a user's default Node does not have, and the phase times of one run
 * @typedef {Readonly<{ preview: unknown; project: string; setUp: boolean }>} Setup what `maia setup` planned, the Project the run works in, and whether setup confirmed its plan
 * @typedef {Pick<Run, "entries" | "times"> & Readonly<{ found: Readonly<Record<string, string>>; preview: unknown }>} Connected one machine's rows and phase times, the executable `maia connection detect` found for each executor, and what `maia setup` planned there
 */

/** Every executor the Node registers, as `packages/protocol/src/executor/policy.ts` names it. @type {ReadonlyArray<Spec>} */
export const HARNESSES = [
  { harness: "claude-code", integration: "claude-code", vendor: true },
  { harness: "codex-cli", integration: "codex", vendor: true },
  { harness: "grok-cli", integration: "grok-cli", vendor: false },
  { harness: "antigravity", integration: "antigravity", vendor: false },
  { harness: "pi", integration: "pi", vendor: false },
  { harness: "maia-agent", integration: "maia-agent", vendor: false },
];

/** The caller's variables a run keeps; no `MAIA_*`, desktop bus or credential variable reaches the Node. */
const CALLER_KEYS = ["LANG", "SHELL", "TERM", "USER"];

const FOLDERS = [
  "home",
  "maia-home",
  "state",
  "config",
  "data",
  "cache",
  "run",
  "repository",
  "signed-out",
];

/**
 * Stand-ins for Claude Code and Codex that answer the probes `maia setup`
 * makes of them as the real CLI does, on the stream it uses
 * (`services/node/src/connection/testing/vendor-fakes.ts`): the version,
 * and the status probe, signed in with exit 0 when their sign-in file
 * lies under `HOME`, and otherwise signed out with exit 1. They sit last on
 * a clean machine's PATH, so a CLI the host has comes first, and a host
 * with neither still takes the signed-out path. They are scripts, which
 * the Node refuses as a Claude Code executable, so a stand-in Claude Code
 * stops at detection.
 * @typedef {Readonly<{ credential: string; name: string; probe: string; signedIn: string; signedOut: string; stream: "stderr" | "stdout"; version: string }>} SignedOut
 * @type {ReadonlyArray<SignedOut>}
 */
export const SIGNED_OUT = [
  {
    credential: ".claude/.credentials.json",
    name: "claude",
    probe: "auth status --json",
    signedIn:
      '{"loggedIn":true,"authMethod":"claude.ai","apiProvider":"firstParty"}',
    signedOut:
      '{"loggedIn":false,"authMethod":"none","apiProvider":"firstParty"}',
    stream: "stdout",
    version: "2.1.0 (Claude Code)",
  },
  {
    credential: ".codex/auth.json",
    name: "codex",
    probe: "login status",
    signedIn: "Logged in using ChatGPT",
    signedOut: "Not logged in",
    stream: "stderr",
    version: "codex-cli 0.170.0",
  },
];

/**
 * A stand-in's program: any other command exits 2 at once.
 * @param {Omit<SignedOut, "name">} cli
 */
export const signedOutSource = ({
  credential,
  probe,
  signedIn,
  signedOut,
  stream,
  version,
}) =>
  `#!${process.execPath}
const { existsSync } = require("node:fs");
const { join } = require("node:path");
const cli = process.argv.slice(2).join(" ");
if (cli === "--version") {
  process.stdout.write(${JSON.stringify(`${version}\n`)});
  process.exit(0);
}
if (cli === ${JSON.stringify(probe)}) {
  const home = process.env.HOME;
  const signedIn =
    home !== undefined && existsSync(join(home, ${JSON.stringify(credential)}));
  process.${stream}.write(
    signedIn ? ${JSON.stringify(`${signedIn}\n`)} : ${JSON.stringify(`${signedOut}\n`)},
  );
  process.exit(signedIn ? 0 : 1);
}
process.stderr.write("The stand-in has no command " + cli + "\\n");
process.exit(2);
`;

/**
 * A clean machine under `root`: HOME, `MAIA_HOME` and every XDG folder sit
 * under it, so no CLI finds a sign-in and nothing reaches the caller's
 * home, Node or user service manager. The PATH finds this checkout's `maia`
 * and `maia-node` first, then the caller's, where the agent CLIs are, and
 * last the signed-out stand-ins (`SIGNED_OUT`).
 * @param {string} root @param {string} bin @param {NodeJS.ProcessEnv} caller
 * @returns {NodeJS.ProcessEnv}
 */
export const connectEnvironment = (root, bin, caller) => ({
  ["LANG"]: "C.UTF-8",
  ...Object.fromEntries(
    CALLER_KEYS.flatMap((key) =>
      caller[key] === undefined ? [] : [[key, caller[key]]],
    ),
  ),
  ["HOME"]: join(root, "home"),
  ["MAIA_HOME"]: join(root, "maia-home"),
  ["PATH"]: [
    bin,
    dirname(process.execPath),
    ...(caller.PATH ?? "").split(":"),
    join(root, "signed-out"),
  ]
    .filter((folder) => folder !== "")
    .join(":"),
  ["TMPDIR"]: root,
  ["XDG_CACHE_HOME"]: join(root, "cache"),
  ["XDG_CONFIG_HOME"]: join(root, "config"),
  ["XDG_DATA_HOME"]: join(root, "data"),
  ["XDG_RUNTIME_DIR"]: join(root, "run"),
  ["XDG_STATE_HOME"]: join(root, "state"),
});

/**
 * Runs `step` on each item, one after another, so each phase's time is its
 * own and runs never share the host.
 * @template T, R
 * @param {ReadonlyArray<T>} items @param {(item: T) => Promise<R>} step
 * @returns {Promise<R[]>}
 */
const inOrder = (items, step) =>
  items.reduce(
    (/** @type {Promise<R[]>} */ previous, item) =>
      previous.then(async (done) => [...done, await step(item)]),
    Promise.resolve(/** @type {R[]} */ ([])),
  );

/**
 * A default Node's config, with the load limit raised (`NO_LOAD_LIMIT`)
 * when `limitOff`.
 * @param {boolean} limitOff
 */
const defaultConfig = (limitOff) =>
  limitOff ? `[node]\n${NO_LOAD_LIMIT}\n` : "";

/**
 * Writes the root's folders, the `maia` and `maia-node` programs (this
 * checkout's build, or the installed `product`), the signed-out stand-ins,
 * a default Node config (`defaultConfig`), and a repository with one commit.
 * @param {string} root @param {string} bin @param {Readonly<{ limitOff: boolean; product?: Product }>} options
 */
const writeMachine = async (root, bin, { limitOff, product }) => {
  await Promise.all(
    FOLDERS.map((name) => mkdir(join(root, name), { mode: 0o700 })),
  );
  const [cliShim, nodeShim] =
    product === undefined
      ? [shimOf(CLI_BIN), shimOf(NODE_BIN)]
      : [execShim(product.cli), execShim(product.node)];
  await writeFile(join(bin, "maia"), cliShim, { mode: 0o700 });
  await writeFile(join(bin, "maia-node"), nodeShim, { mode: 0o700 });
  await Promise.all(
    SIGNED_OUT.map((cli) =>
      writeFile(join(root, "signed-out", cli.name), signedOutSource(cli), {
        mode: 0o700,
      }),
    ),
  );
  await writeFile(
    join(root, "maia-home", "config.toml"),
    defaultConfig(limitOff),
  );
  initializeFixtureRepository(join(root, "repository"));
  runIsolatedGit({
    arguments: ["commit", "--quiet", "--allow-empty", "-m", "Start"],
    cwd: join(root, "repository"),
  });
};

/**
 * A fresh root for one run, guarded until `tearDown`, refused unless every
 * folder its environment names sits inside it (`assertSandboxed`). It
 * stays out of /tmp on Linux (`nodeRootFolder`): Codex's sandbox refuses a
 * Node whose runtime folder lies there. With `product`, the CLI calls and
 * the Node run the installed programs.
 * @param {boolean} limitOff @param {Product} [product] @returns {Promise<Guarded>}
 */
const cleanMachine = async (limitOff, product) => {
  const root = await realpath(
    await mkdtemp(join(nodeRootFolder(), "maia-provider-connect-")),
  );
  const bin = await realpath(
    await mkdtemp(join(tmpdir(), "maia-provider-connect-bin-")),
  );
  const environment = {
    ...connectEnvironment(root, bin, process.env),
    ...(product === undefined ? {} : { ["MAIA_BENCH_CLI"]: join(bin, "maia") }),
  };
  try {
    assertSandboxed(environment, root);
    await writeMachine(root, bin, {
      limitOff,
      ...(product === undefined ? {} : { product }),
    });
  } catch (error) {
    await removeFolders(root, bin);
    throw error;
  }
  return guard(
    { bin, environment, repository: join(root, "repository"), root },
    ...(product === undefined ? [] : [[join(bin, "maia-node")]]),
  );
};

/** @param {string} text @returns {unknown} */
const parsed = (text) => {
  try {
    return JSON.parse(text);
  } catch {
    return { text: text.slice(0, 400) };
  }
};

/** The JSON on standard output, else on standard error. @param {Buffer[]} out @param {Buffer[]} error */
const bodyOf = (out, error) => {
  const text = Buffer.concat(out).toString("utf8").trim();
  return parsed(
    text === "" ? Buffer.concat(error).toString("utf8").trim() : text,
  );
};

/**
 * `maia --json <arguments>` on the fixture's Node, timed. A refusal is a
 * result, never a throw: the story reads what the Node said. The command
 * runs in its own process group, held by the fixture, so an interrupt
 * stops it and every agent CLI it started.
 * @param {Guarded} fixture @param {ReadonlyArray<string>} arguments_
 * @returns {Promise<Ran>}
 */
const timedCli = (fixture, arguments_) => {
  const began = Date.now();
  const child = spawn(...cliCommand(fixture, arguments_), {
    cwd: fixture.repository,
    detached: true,
    env: fixture.environment,
    stdio: ["ignore", "pipe", "pipe"],
  });
  fixture.held.push(child);
  /** @type {[Promise<Buffer[]>, Promise<Buffer[]>]} */
  const [stdout, stderr] = [child.stdout.toArray(), child.stderr.toArray()];
  /** @type {Promise<Ran>} */
  const done = new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("close", (code) => {
      Promise.all([stdout, stderr])
        .then(([out, error]) => {
          resolve({ body: bodyOf(out, error), code, ms: Date.now() - began });
        })
        .catch(reject);
    });
  });
  return withinTime(done, `maia ${arguments_.join(" ")}`, () => {
    killGroup(child, "SIGKILL");
  });
};

/** A body's result, the inner one when the CLI nests it. @param {unknown} body */
export const payloadOf = (body) =>
  at(body, ["result", "result"]) ?? at(body, ["result"]);

/** What a refused call said. @param {Ran} ran */
const refusalOf = (ran) =>
  String(
    at(ran.body, ["error", "message"]) ??
      at(ran.body, ["text"]) ??
      `exited ${String(ran.code)}`,
  );

/** @param {unknown} value @returns {ReadonlyArray<unknown>} */
const listAt = (value) => (Array.isArray(value) ? value : []);

/** The error code of a refused call, when its body carries one. @param {Ran | undefined} ran */
export const codeOf = (ran) => {
  const code = at(ran?.body, ["error", "code"]);
  return typeof code === "string" ? code : undefined;
};

/**
 * The executable `maia connection detect` found for each executor.
 * @param {unknown} detect @returns {Readonly<Record<string, string>>}
 */
export const foundOf = (detect) =>
  Object.fromEntries(
    listAt(at(payloadOf(detect), ["executors"])).flatMap((each) => {
      const path = at(each, ["binary", "path"]);
      return typeof path === "string"
        ? [[String(at(each, ["executor"])), path]]
        : [];
    }),
  );

/** The code the Node gives a plan whose executable it found but will not approve, a forwarding shim say. */
const FOUND_BUT_REFUSED = "configuration_invalid";
/** The code the Node gives a plan this platform cannot approve. */
const PLATFORM_REFUSED = "command_not_implemented";

/**
 * Whether Maia found the harness's CLI: `maia connection detect` for the
 * CLIs `maia setup` handles, and the integration plan for the others. A
 * plan counts when it succeeded, or when the Node found the executable and
 * refused it (`configuration_invalid`). Any other refusal, such as
 * `resource_not_found` for a missing executable or `command_not_implemented`
 * on a platform that approves none, counts as not found.
 * @param {Spec} spec @param {Readonly<{ detect: unknown; plan?: Ran }>} seen
 */
export const detectedOf = (spec, { detect, plan }) => {
  if (spec.vendor)
    return listAt(at(payloadOf(detect), ["executors"])).some(
      (item) =>
        at(item, ["executor"]) === spec.harness &&
        at(item, ["binary", "found"]) === true,
    );
  if (plan === undefined) return false;
  return plan.code === 0 || codeOf(plan) === FOUND_BUT_REFUSED;
};

/**
 * A smoke check carries the Node's message without its code, so these
 * match the Node's own sentences: no account granted to the Project, no
 * vendor account to pick, or a signed-out account or CLI.
 */
const NEEDS_SIGN_IN =
  /account is granted to Project|has no vendor account to pick|\bsigned out\b/iu;
/** A harness the Node refuses on this platform and runs on another. */
const PLATFORM_ONLY =
  /cannot \S.* on (?:linux|darwin|win32), so it runs no Session/iu;
/** A harness the Node refuses on every platform. */
const RUNS_NONE = /\bso it runs no Session\b/iu;

/**
 * The verdict of `maia doctor --smoke`: `yes` when every check passed;
 * otherwise the first failed check's detail, read as a harness this
 * platform refuses, a harness every platform refuses, a missing sign-in,
 * or a plain failure.
 * @param {unknown} checks the smoke's checks
 * @returns {Readonly<{ reason?: string; verified: Harness["verified"] }>}
 */
export const verdictOf = (checks) => {
  const all = listAt(checks);
  const failed = all.find((check) => at(check, ["ok"]) !== true);
  if (all.length > 0 && failed === undefined) return { verified: "yes" };
  const reason = String(at(failed, ["detail"]) ?? "the smoke gave no checks");
  if (PLATFORM_ONLY.test(reason)) return { reason, verified: "unsupported" };
  if (RUNS_NONE.test(reason)) return { reason, verified: "refused" };
  if (NEEDS_SIGN_IN.test(reason)) return { reason, verified: "needs-sign-in" };
  return { reason, verified: "no" };
};

/**
 * The steps `maia setup` leaves to a person for one CLI, as its plan words
 * them: a skipped or waiting step, with the command it names.
 * @param {unknown} plan the setup preview's `plan` @param {string} harness
 */
export const setupStepsOf = (plan, harness) =>
  listAt(at(plan, ["steps"]))
    .filter(
      (step) =>
        at(step, ["executor"]) === harness &&
        ["needs-person", "skipped"].includes(String(at(step, ["state"]))),
    )
    .map((step) => {
      const command = at(step, ["command"]);
      return `${String(at(step, ["text"]))}${typeof command === "string" ? `; run '${command}'` : ""}`;
    });

/** Whether the setup preview would set this CLI up. @param {unknown} preview @param {string} harness */
const setupTakes = (preview, harness) =>
  listAt(at(preview, ["items"])).some(
    (item) =>
      at(item, ["executor"]) === harness && at(item, ["reason"]) === undefined,
  );

/**
 * `maia setup`, the documented front door for the CLIs it handles: the
 * preview, then `--yes` when the preview has work. It registers the
 * repository as a Project when it sets up a CLI; when it sets none up, the
 * run registers it, as a person would with `maia project register`.
 * @param {Guarded} fixture @param {Map<string, number>} times @param {string} prefix
 * @returns {Promise<Setup>}
 */
const setUpVendors = async (fixture, times, prefix) => {
  const dry = await timedCli(fixture, ["setup", "--dry-run"]);
  const preview = payloadOf(dry.body);
  const changes = listAt(at(preview, ["plan", "steps"])).some(
    (step) => at(step, ["state"]) === "change",
  );
  const confirmed = changes
    ? await timedCli(fixture, ["setup", "--yes"])
    : undefined;
  times.set(`${prefix}setup`, dry.ms + (confirmed?.ms ?? 0));
  const fromSetup = at(payloadOf(confirmed?.body), ["project", "projectId"]);
  if (typeof fromSetup === "string")
    return { preview, project: fromSetup, setUp: confirmed?.code === 0 };
  const registered = await timedCli(fixture, [
    "project",
    "register",
    fixture.repository,
  ]);
  times.set(`${prefix}project`, registered.ms);
  const project = at(payloadOf(registered.body), ["projectId"]);
  if (typeof project !== "string")
    throw new Error(`no Project registered: ${refusalOf(registered)}`);
  return { preview, project, setUp: false };
};

/**
 * `maia integration plan` and `apply`: the approval a person gives each
 * harness's executable. Resolves with the plan, whether it applied, and
 * why not.
 * @param {Guarded} fixture @param {Spec} spec
 */
const approve = async (fixture, spec) => {
  const plan = await timedCli(fixture, [
    "integration",
    "plan",
    spec.integration,
  ]);
  const planId = at(payloadOf(plan.body), ["plan", "planId"]);
  if (plan.code !== 0 || typeof planId !== "string")
    return {
      applied: false,
      ms: plan.ms,
      plan,
      reason: refusalOf(plan),
      unsupported: codeOf(plan) === PLATFORM_REFUSED,
    };
  const apply = await timedCli(fixture, [
    "integration",
    "apply",
    spec.integration,
    "--plan",
    planId,
  ]);
  return {
    applied: apply.code === 0,
    ms: plan.ms + apply.ms,
    plan,
    ...(apply.code === 0 ? {} : { reason: refusalOf(apply) }),
    unsupported: false,
  };
};

/**
 * The row of a harness Maia did not connect: setup's steps, the install
 * step when the CLI is missing, and the reason. Its verdict says `unsupported` when
 * this platform approves no such executable, else `no`.
 * @param {Readonly<{ connected: boolean; detected: boolean; harness: string; standIn: boolean }>} base
 * @param {Readonly<{ reason?: string; steps: ReadonlyArray<string>; unsupported: boolean; vendor: boolean }>} why
 * @returns {Harness}
 */
const unconnected = (base, { reason, steps, unsupported, vendor }) => {
  const said =
    reason ?? (base.detected ? "not connected" : "not on the Node's PATH");
  const install =
    vendor && !base.detected
      ? [`install it: maia connection install ${base.harness}`]
      : [];
  return {
    ...base,
    personSteps: [...new Set([...steps, ...install, said])],
    reason: said,
    verified: unsupported ? "unsupported" : "no",
  };
};

/**
 * `maia doctor --smoke` on a connected harness, read as a verdict.
 * @param {Guarded} fixture @param {Readonly<{ harness: string; project: string }>} target
 */
const smokeOf = async (fixture, { harness, project }) => {
  const smoke = await timedCli(fixture, [
    "doctor",
    "--smoke",
    "--project",
    project,
    "--harness",
    harness,
    "--timeout",
    "45s",
  ]);
  const checks =
    at(payloadOf(smoke.body), ["checks"]) ?? at(smoke.body, ["checks"]);
  return { ms: smoke.ms, ...verdictOf(checks) };
};

/**
 * The row of a connected harness: setup's steps and the smoke's verdict.
 * @param {Readonly<{ connected: boolean; detected: boolean; harness: string; standIn: boolean }>} base
 * @param {ReadonlyArray<string>} steps
 * @param {Readonly<{ reason?: string; verified: Harness["verified"] }>} verdict
 * @returns {Harness}
 */
const verifiedRow = (base, steps, { reason, verified }) => ({
  ...base,
  personSteps: [
    ...new Set([...steps, ...(reason === undefined ? [] : [reason])]),
  ],
  ...(reason === undefined ? {} : { reason }),
  verified,
});

/**
 * One harness after detection and setup: connect it unless setup did, then
 * verify it with a smoke Session.
 * @param {Guarded} fixture @param {Spec} spec
 * @param {Readonly<{ detect: unknown; prefix: string; project: string; setup: Setup; standIn: boolean; times: Map<string, number> }>} context
 * @returns {Promise<Harness>}
 */
const connectHarness = async (fixture, spec, context) => {
  const { detect, prefix, project, setup, standIn, times } = context;
  const { harness, vendor } = spec;
  const fromSetup = setup.setUp && setupTakes(setup.preview, harness);
  const missing = vendor && !detectedOf(spec, { detect });
  const approval =
    fromSetup || missing ? undefined : await approve(fixture, spec);
  if (approval !== undefined)
    times.set(`${prefix}connect-${harness}`, approval.ms);
  const connected = fromSetup || approval?.applied === true;
  const detected = detectedOf(spec, { detect, plan: approval?.plan });
  const base = { connected, detected, harness, standIn };
  const steps = vendor
    ? setupStepsOf(at(setup.preview, ["plan"]), harness)
    : [];
  if (!connected)
    return unconnected(base, {
      ...(approval?.reason === undefined ? {} : { reason: approval.reason }),
      steps,
      unsupported: approval?.unsupported === true,
      vendor,
    });
  const verdict = await smokeOf(fixture, { harness, project });
  times.set(`${prefix}verify-${harness}`, verdict.ms);
  return verifiedRow(base, steps, verdict);
};

/**
 * One run on a fixture whose Node is ready: detect (`maia connection
 * detect`), `maia setup`, then each harness in turn. `flow` runs from the
 * first command to the last.
 * @param {Guarded} fixture @param {ReadonlyArray<Spec>} specs @param {boolean} standIn
 * @returns {Promise<Connected>}
 */
const connectRun = async (fixture, specs, standIn) => {
  const prefix = standIn ? "stand-in-" : "";
  /** @type {Map<string, number>} */
  const times = new Map();
  const began = Date.now();
  const detect = await timedCli(fixture, ["connection", "detect"]);
  times.set(`${prefix}detect`, detect.ms);
  const setup = await setUpVendors(fixture, times, prefix);
  const entries = await inOrder(specs, (spec) =>
    connectHarness(fixture, spec, {
      detect: detect.body,
      prefix,
      project: setup.project,
      setup,
      standIn,
      times,
    }),
  );
  times.set(`${prefix}flow`, Date.now() - began);
  return {
    entries,
    found: foundOf(detect.body),
    preview: setup.preview,
    times,
  };
};

/**
 * Runs `step` on a ready Node of a fixture, then stops the Node and
 * removes the fixture.
 * @template T
 * @param {Guarded} fixture @param {() => Promise<T>} step
 */
const onNode = async (fixture, step) => {
  /** @type {import("../harness/measure-node.mjs").RunningNode | undefined} */
  let node;
  try {
    node = await startNode(fixture);
    return await step();
  } finally {
    await tearDown(fixture, node);
  }
};

const CODEX = HARNESSES.filter(({ harness }) => harness === "codex-cli");

/**
 * Throws when the stand-in control gave no row, or a row Maia did not
 * detect, connect and verify. On this checkout's test-mode Node that is the
 * run's own machinery failing, and its rows would say nothing about the
 * harnesses. On an installed Node (`judged`) the control is the story's
 * proof that Maia detects, connects and runs a provider CLI, so it fails
 * the story (`StoryFailure`).
 * @param {ReadonlyArray<Harness>} entries the control's rows @param {boolean} [judged]
 */
export const requireControl = (entries, judged = false) => {
  const broken = entries.find(
    ({ connected, detected, verified }) =>
      !detected || !connected || verified !== "yes",
  );
  if (entries.length > 0 && broken === undefined) return;
  const why = broken === undefined ? "it gave no row" : keyOf(broken);
  const message = `the stand-in control did not verify: ${broken?.reason ?? why}`;
  throw judged ? new StoryFailure(message) : new Error(message);
};

/** What the stand-in control's Node has that a user's default Node does not. */
export const CONTROL_SETTINGS = [
  `the stand-in control: ${TEST_MODE}`,
  "the stand-in control: the Node's config.toml allows a host-authority Session; the smoke asks for none",
];

/**
 * The stand-in control's fixture: this checkout's test-mode Node, or for
 * `product` the installed Node with a default config, which finds the
 * stand-in Codex on its PATH as a user's Node finds an agent CLI.
 * @param {boolean} limitOff @param {Product} [product] @returns {Promise<Guarded>}
 */
const controlMachine = async (limitOff, product) => {
  if (product === undefined) return guard(await makeFixture(!limitOff));
  const fixture = await sandboxFixture(product);
  await writeFile(
    join(fixture.root, "maia-home", "config.toml"),
    `${defaultConfig(limitOff)}[runtime]\nroot = ${JSON.stringify(fixture.root)}\n`,
  );
  return fixture;
};

const RECORD = "provider-connect-run.json";

/**
 * What the verifier checks besides the control's Node: each machine's
 * rows; on the clean machine, the executables detect found, the folder of
 * the signed-out stand-ins, what `maia setup` said of each CLI and the
 * steps it planned; and the stand-in Codex the control's Node must have
 * approved.
 * @param {Connected} clean @param {Connected} control
 * @param {Readonly<{ executable: string; standIns: string }>} paths
 */
export const recordOf = (clean, control, { executable, standIns }) => ({
  clean: {
    entries: clean.entries,
    found: clean.found,
    items: listAt(at(clean.preview, ["items"])).map((item) => ({
      auth: at(item, ["auth"]),
      executor: at(item, ["executor"]),
      reason: at(item, ["reason"]),
    })),
    standIns,
    steps: listAt(at(clean.preview, ["plan", "steps"])),
  },
  control: { entries: control.entries, executable },
});

/**
 * Runs the story's verifier on the stand-in control's Node with the run's
 * record. @param {Guarded} control @param {unknown} record
 */
const verifyOn = async (control, record) => {
  const path = join(control.root, RECORD);
  await writeFile(path, JSON.stringify(record), { mode: 0o600 });
  await runVerifier(control, "provider-connect", {
    ["MAIA_BENCH_EXPECTED"]: path,
  });
};

/**
 * One run: the clean machine, then the stand-in control, which must be
 * detected, connected and verified (`requireControl`). On a host whose load
 * has reached a default Node's limit (`crowdedHost`), both raise that limit
 * and the run's settings say so. With `product`, both run the installed
 * packages, and the control runs a default Node.
 * @param {Product} [product] @returns {Promise<Run>}
 */
const connectOnce = async (product) => {
  const limitOff = crowdedHost();
  const real = await cleanMachine(limitOff, product);
  const clean = await onNode(real, () => connectRun(real, HARNESSES, false));
  const control = await controlMachine(limitOff, product);
  const standIn = await onNode(control, async () => {
    const run = await connectRun(control, CODEX, true);
    requireControl(run.entries, product !== undefined);
    await verifyOn(
      control,
      recordOf(clean, run, {
        executable: join(control.root, "bin", "codex"),
        standIns: join(real.root, "signed-out"),
      }),
    );
    return run;
  });
  return {
    entries: [...clean.entries, ...standIn.entries],
    settings: [
      ...(limitOff ? [LOAD_LIMIT_OFF] : []),
      ...(product === undefined ? CONTROL_SETTINGS : []),
    ],
    times: new Map([...clean.times, ...standIn.times]),
  };
};

/** @param {Harness} entry */
const keyOf = ({ connected, detected, verified }) =>
  `detected ${String(detected)}, connected ${String(connected)}, verified ${verified}`;

/**
 * The rows of the last run, and a note for each harness whose outcome
 * changed between runs, naming the runs.
 * @param {ReadonlyArray<ReadonlyArray<Harness>>} runs
 * @returns {Readonly<{ harnesses: Harness[]; notes: string[] }>}
 */
export const summarize = (runs) => {
  const last = runs.at(-1) ?? [];
  const notes = last.flatMap((entry) => {
    const seen = runs.map(
      (run) =>
        run.find(
          (other) =>
            other.harness === entry.harness && other.standIn === entry.standIn,
        ) ?? entry,
    );
    const kinds = [...new Set(seen.map(keyOf))];
    return kinds.length === 1
      ? []
      : [
          `${entry.harness}${entry.standIn ? " (stand-in)" : ""} changed between runs: ${seen.map((other, index) => `run ${String(index + 1)} ${keyOf(other)}`).join("; ")}`,
        ];
  });
  return { harnesses: [...last], notes };
};

/** One series per phase, over the runs that reached it. @param {ReadonlyArray<Map<string, number>>} times @returns {Series[]} */
export const seriesOfTimes = (times) =>
  [...new Set(times.flatMap((map) => [...map.keys()]))].toSorted().map((name) =>
    seriesOf(
      name,
      "ms",
      times.flatMap((map) => {
        const value = map.get(name);
        return value === undefined ? [] : [value];
      }),
    ),
  );

export const NOTES = [
  "each run starts a fresh Node on a fresh root with a fresh HOME and XDG folders, so no CLI is signed in and no credential is read",
  "the agent CLIs come from the caller's PATH; the Node gets no MAIA_*, desktop bus or credential variable",
  "last on that PATH come stand-in claude and codex programs that report themselves signed out, so a host without those CLIs still takes the signed-out path; the Node refuses a script as Claude Code, so a stand-in Claude Code stops at detection",
  "detect is one clock for every harness: maia connection detect; another harness counts as detected when its integration plan succeeds or the Node found its executable and refused it",
  "setup is maia setup --dry-run, then --yes when it has work; project is maia project register when setup registered none",
  "connect-<harness> is maia integration plan and apply; a harness maia setup approved has none",
  "verify-<harness> is maia doctor --smoke with a 45 s timeout, run only on a connected harness",
  "flow runs from the first detect command to the last verify",
  "connected means Maia approved the harness's executable; verified yes means a smoke Session answered, unsupported that this platform refuses the harness, refused that every platform does",
  "maia-agent resolves the maia on the run's PATH: this checkout's CLI, or with --from the installed one",
  "rows with standIn true and stand-in-* series run on the stand-in Codex of the onboarding drive, which reports itself signed in; with --from it runs on a default installed Node; a control Maia did not detect, connect and verify blocks the run, or with --from fails it",
  "each run keeps a default Node's load limit unless the host is crowded (crowdedHost); settings names the limit when a run raised it",
];

/**
 * One run's outcome: its rows, or why it stopped, failed when a judged step
 * went wrong (`StoryFailure`) and blocked otherwise.
 * @param {number} index @param {Product} [product]
 * @returns {Promise<Readonly<{ blocked?: string; failed?: string; run?: Run }>>}
 */
const outcomeOf = async (index, product) => {
  try {
    return { run: await connectOnce(product) };
  } catch (error) {
    const reason = `run ${String(index + 1)}: ${messageOf(error).slice(0, 300)}`;
    return error instanceof StoryFailure
      ? { failed: reason }
      : { blocked: reason };
  }
};

/**
 * Measures the KPI: `runs` runs, each a clean machine then the stand-in
 * control, on this checkout's build or the installed `product`.
 * @param {Readonly<{ product?: Product; runs: number }>} options
 */
export const providerConnect = async ({ product, runs }) => {
  /** @type {number[]} */
  const loads = [];
  const outcomes = await inOrder(
    Array.from({ length: runs }, (_value, index) => index),
    (index) => {
      loads.push(load1());
      return outcomeOf(index, product);
    },
  );
  const done = outcomes.flatMap(({ run }) => (run === undefined ? [] : [run]));
  const blocked = outcomes.find((outcome) => outcome.blocked)?.blocked;
  const failed = outcomes.find((outcome) => outcome.failed)?.failed;
  const { harnesses, notes } = summarize(done.map(({ entries }) => entries));
  return {
    ...(blocked === undefined ? {} : { blocked }),
    ...(failed === undefined ? {} : { failed }),
    executor: "the agent CLIs on this PATH, and codex-cli (stand-in agent)",
    harnesses,
    loads,
    notes: [...NOTES, ...notes],
    series: seriesOfTimes(done.map(({ times }) => times)),
    settings: [...new Set(done.flatMap(({ settings }) => settings))],
  };
};
