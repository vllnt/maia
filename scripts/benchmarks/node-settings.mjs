import { readdirSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { createConnection } from "node:net";
import { join } from "node:path";

import {
  cli,
  configure,
  crowdedHost,
  forget,
  HOST_AUTHORITY,
  LOAD_LIMIT_OFF,
  runProgram,
  sandboxFixture,
  signalNode,
  startDocumented,
  strayProcesses,
  tearDown,
  TEST_MODE,
  textAt,
} from "./measure-node.mjs";
import { groupHelp } from "./node-settings-help.mjs";
import { at, sandboxRuns, StoryFailure } from "./onboarding-drive.mjs";
import { runVerifier, verifiedRuns } from "./verified-story.mjs";

/**
 * The node-settings story, on a default Node whose setup never ran: `maia
 * setup --config` applies a file by the digest of its plan and refuses a
 * plan whose digest changed; a bad value of each documented key stops the
 * CLI and the Node itself naming its key and never its value; a valid cap
 * takes effect at start, not while the Node runs, and the next start reads
 * the file again over an old variable; a second profile's Node reads the
 * same file and keeps its own folder; the Node holds its cap; and
 * `maia-node` answers each command group's `--help` and a leading
 * `--json` without reading a broken file. The
 * story's verifier then reads the Node and the record of the run
 * (`MAIA_BENCH_EXPECTED`).
 *
 * @typedef {import("./measure-node.mjs").Guarded} Guarded
 * @typedef {import("./measure-node.mjs").RunningNode} RunningNode
 * @typedef {Readonly<{ code: number | null; output: string; timedOut: boolean }>} Exit a command's exit code, everything it printed and whether it still ran at its deadline
 * @typedef {Readonly<{ cli: Exit; key: string; listening: number; node: Exit; ports: number; running: number; status: Exit; value: string }>} Refusal one bad setting: what `maia node start`, `maia status` and `maia-node` itself did with it, then the count of Node ports the root names, of those that still accepted a connection, and of the root's processes still running
 * @typedef {readonly [string, string, string]} Setting a table, a key and its value as written
 */

const STORY = "node-settings";
/** A plainly fake value, made of fixed words. */
const PLANTED = ["fake", "planted", "value"].join("-");
/** The `[node]` cap the story sets; a default Node allows 8. */
const CAP = 5;
/** The cap the file holds at the last start: one, so one Session fills it. */
const LAST_CAP = 1;
/** What the old `MAIA_NODE_MAX_ACTIVE_SESSIONS` asks for; no build reads it. */
const LEGACY_CAP = 7;
/** The Session slots the setup file asks for; an account gets 2 by default. */
const SLOTS = 3;
/** A number out of range for every numeric key, and rare in any output. */
const TOO_BIG = "98765";
/** The second profile's name. */
const PROFILE = "dev2";
/** A certificate bundle for `NODE_EXTRA_CA_CERTS`; Node warns and goes on without a missing one. */
const CA_BUNDLE = "/etc/ssl/certs/ca-certificates.crt";
const quoted = JSON.stringify(PLANTED);
/**
 * One bad value of each key the settings pages document, as written; the
 * error must name `table.key`. A bare word is no TOML value at all.
 * @type {ReadonlyArray<Setting>}
 */
const BAD = [
  ["node", "max_active_sessions", quoted],
  ["node", "max_active_sessions", "6400"],
  ["node", "max_active_sessions", PLANTED],
  ["node", "fake_unknown_key", quoted],
  ["node", "auto_resume_limit", TOO_BIG],
  ["node", "default_account_sessions", TOO_BIG],
  ["node", "headroom_enabled", quoted],
  ["node", "max_load_per_cpu", TOO_BIG],
  ["node", "min_disk_free_percent", TOO_BIG],
  ["node", "min_disk_free_gib", TOO_BIG],
  ["node", "min_memory_available_percent", TOO_BIG],
  ["node", "warn_memory_available_percent", TOO_BIG],
  ["node", "panel_origin", JSON.stringify(`http://${PLANTED}.example.com`)],
  ["node", "port_range", quoted],
  ["node", "headless_approvals", quoted],
  ["node", "host_authority", quoted],
  ["node", "secret_store", quoted],
  ["node", "turn_attachment_max_bytes", `${TOO_BIG}0`],
  ["node", "turn_attachment_types", quoted],
  ["node", "compile_cache", quoted],
  ["node", "editor_command", JSON.stringify(`${PLANTED} editor`)],
  ["node", "editor_arguments", quoted],
  ["network", "https_proxy", quoted],
  ["network", "ca_file", JSON.stringify(PLANTED.repeat(250))],
  ["log", "level", quoted],
  ["telemetry", "enabled", quoted],
  ["runtime", "root", quoted],
];
/** The load limit off, where `crowdedHost` says host load would refuse a Session. @type {Setting} */
const LOAD_OFF = ["node", "max_load_per_cpu", "1000"];
/** Host authority on, where the sandbox cannot run. @type {Setting} */
const AUTHORITY_ON = ["node", "host_authority", '"enabled"'];

/**
 * A value the schema takes and the Node itself refuses, at start: a
 * certificate file it cannot read.
 * @type {Setting}
 */
const CA_UNREADABLE = [
  "network",
  "ca_file",
  JSON.stringify(`/${PLANTED}/ca.pem`),
];

/**
 * Another such value: a root too long for the Node's socket, inside the
 * fixture's root, where the launcher can make its compile cache, as it
 * can in a root a person picks.
 * @param {Guarded} fixture @returns {Setting}
 */
const rootTooLong = (fixture) => [
  "runtime",
  "root",
  JSON.stringify(
    join(fixture.root, ...Array.from({ length: 6 }, () => PLANTED)),
  ),
];

/**
 * `text` with `key = value` in place of the key's line, or first in its
 * table, or in a new table before the rest.
 * @param {string} text @param {Setting} setting
 */
const settingIn = (text, [table, key, value]) => {
  const line = `${key} = ${value}`;
  const existing = new RegExp(`^${key} = .*$`, "mu");
  if (existing.test(text)) return text.replace(existing, () => line);
  const header = `[${table}]\n`;
  return text.includes(header)
    ? text.replace(header, () => `${header}${line}\n`)
    : `${header}${line}\n${text}`;
};

/**
 * Writes `config.toml` as `base` with each setting (`settingIn`).
 * @param {string} config @param {string} base @param {...Setting} settings
 */
const withSetting = (config, base, ...settings) =>
  writeFile(config, settings.reduce(settingIn, base));

/** A command's exit code, all it printed and whether it hit its deadline. @param {Readonly<{ code: number | null; stderr: string; stdout: string; timedOut: boolean }>} run @returns {Exit} */
const exitOf = ({ code, stderr, stdout, timedOut }) => ({
  code,
  output: `${stdout}${stderr}`,
  timedOut,
});

/**
 * `maia --json setup --config <file>` with `flags`, and `input` on its
 * standard input when given; resolves with the exit and the JSON body of
 * its standard output, if it printed one.
 * @param {Guarded} fixture @param {Readonly<{ file: string; flags: ReadonlyArray<string>; input?: string }>} run
 */
const setupRun = async (fixture, { file, flags, input }) => {
  const run = await runProgram(
    fixture,
    ["maia", "--json", "setup", "--config", file, ...flags],
    { input },
  );
  /** @type {unknown} */
  const body = run.stdout.trim().startsWith("{")
    ? JSON.parse(run.stdout)
    : undefined;
  return { body, exit: exitOf(run), stdout: run.stdout };
};

/** The digest with its first hex digit changed. @param {string} digest */
const tamper = (digest) =>
  digest.replace(/^sha256:(.)/u, (_, first) =>
    first === "0" ? "sha256:1" : "sha256:0",
  );

/** The count of items a list command names. @param {Guarded} fixture @param {ReadonlyArray<string>} list */
const countOf = async (fixture, list) => {
  const items = at(await cli(fixture, list), ["items"]);
  return Array.isArray(items) ? items.length : -1;
};

/**
 * Pipes the previewed plan back to `--confirm-stdin`, once with one digit
 * of its digest changed, which the CLI must refuse, then unchanged, which
 * must apply it; resolves with the refusal, the accounts and Projects
 * between the two, and the input digest the Node confirmed.
 * @param {Guarded} fixture @param {Readonly<{ digest: string; file: string; stdout: string }>} plan
 */
const confirmByDigest = async (fixture, { digest, file, stdout }) => {
  const flags = ["--confirm-stdin"];
  const changed = stdout.replace(digest, tamper(digest));
  const tampered = await setupRun(fixture, { file, flags, input: changed });
  const afterTamper = {
    connections: await countOf(fixture, ["connection", "list"]),
    projects: await countOf(fixture, ["project", "list"]),
  };
  const applied = await setupRun(fixture, { file, flags, input: stdout });
  if (applied.exit.code !== 0)
    throw new StoryFailure(
      `maia setup --config --confirm-stdin exited ${String(applied.exit.code)}: ${applied.exit.output.slice(-400)}`,
    );
  const confirmed = ["result", "result", "result", "inputDigest"];
  const appliedDigest = at(applied.body, confirmed);
  return { afterTamper, appliedDigest, tampered: tampered.exit };
};

/**
 * Writes the setup file, previews it and confirms its plan by digest
 * (`confirmByDigest`); resolves with what the verifier compares.
 * @param {Guarded} fixture
 */
const setupByDigest = async (fixture) => {
  const file = join(fixture.root, "setup.json");
  const choices = { executors: ["codex-cli"], maxSessions: SLOTS, version: 1 };
  await writeFile(file, JSON.stringify(choices));
  const plan = await setupRun(fixture, { file, flags: ["--dry-run"] });
  const digest = at(plan.body, ["result", "result", "plan", "digest"]);
  if (typeof digest !== "string")
    throw new StoryFailure(
      `maia setup --config --dry-run gave no plan: ${plan.exit.output.slice(-400)}`,
    );
  const confirmed = await confirmByDigest(fixture, {
    digest,
    file,
    stdout: plan.stdout,
  });
  const project = at(plan.body, [
    "result",
    "result",
    "plan",
    "project",
    "name",
  ]);
  const previewed = at(plan.body, ["result", "result", "inputDigest"]);
  return { ...confirmed, digest, previewed, project, slots: SLOTS };
};

/** Whether a loopback port accepts a connection within two seconds. @param {number} port @returns {Promise<boolean>} */
const accepts = (port) =>
  new Promise((resolve) => {
    const socket = createConnection({ host: "127.0.0.1", port });
    const close = (/** @type {boolean} */ open) => {
      socket.destroy();
      resolve(open);
    };
    socket.setTimeout(2000, () => {
      close(false);
    });
    socket.once("connect", () => {
      close(true);
    });
    socket.once("error", () => {
      close(false);
    });
  });

/**
 * The Node ports under the fixture's root: the count the `loopback-port`
 * files name (`known`) and the count of those that accept a connection
 * (`open`). A Node writes the loopback port it serves on to that file,
 * which stays after it stops, and a restarted Node serves on that port
 * again, so the files name every port a Node of this root would listen
 * on. A bare TCP connection cannot tell a Node from another program that
 * took the port after the Node stopped, so such a program fails the run
 * (a false failure, never a false pass).
 * @param {Guarded} fixture
 */
const listening = async (fixture) => {
  const files = readdirSync(fixture.root, {
    recursive: true,
    withFileTypes: true,
  }).filter((entry) => entry.isFile() && entry.name === "loopback-port");
  const ports = await Promise.all(
    files.map(async (entry) =>
      Number(await readFile(join(entry.parentPath, entry.name), "utf8")),
    ),
  );
  const known = ports.filter((port) => Number.isInteger(port) && port > 0);
  const open = await Promise.all(known.map(accepts));
  return { known: known.length, open: open.filter(Boolean).length };
};

/**
 * Stops the Node with SIGTERM and forgets it.
 * @param {Guarded} fixture @param {RunningNode} node
 */
const stopped = async (fixture, node) => {
  await signalNode(node, "SIGTERM");
  forget(fixture, node.pid);
};

/**
 * How long the Node's own program may run with a bad setting: it reads
 * its settings before it serves, so it exits at once, and one that still
 * runs at this deadline accepted the setting.
 */
const NODE_DEADLINE = 20_000;

/**
 * The processes still running whose command line or environment names the
 * fixture's root: a Node a start left behind, whatever port it took and
 * whether it serves yet. The root comes from a fresh temporary folder.
 * @param {Guarded} fixture
 */
const rootProcesses = (fixture) =>
  strayProcesses(fixture.root, "/proc", ["cmdline", "environ"]).length;

/**
 * The Node's own program as a start runs it, within `NODE_DEADLINE`.
 * @param {Guarded} fixture
 */
const nodeItself = (fixture) => {
  const [program = "", ...rest] = fixture.nodeCommand;
  return runProgram(fixture, [program, ...rest, "--desktop"], {
    deadline: NODE_DEADLINE,
  });
};

/**
 * With each bad setting in turn, on a stopped Node: `maia node start`,
 * `maia status` and the Node's own program (`nodeItself`), then the Node
 * ports under the root (`listening`) and the root's processes.
 * @param {Guarded} fixture @param {Readonly<{ base: string; config: string }>} file
 * @returns {Promise<Refusal[]>}
 */
const refusals = (fixture, { base, config }) =>
  BAD.reduce(async (/** @type {Promise<Refusal[]>} */ previous, setting) => {
    const done = await previous;
    await withSetting(config, base, setting);
    const start = await runProgram(fixture, ["maia", "node", "start"]);
    const status = await runProgram(fixture, ["maia", "status"]);
    const node = await nodeItself(fixture);
    const { known, open } = await listening(fixture);
    const [table, key, value] = setting;
    const refusal = {
      cli: exitOf(start),
      key: `${table}.${key}`,
      listening: open,
      node: exitOf(node),
      ports: known,
      running: rootProcesses(fixture),
      status: exitOf(status),
      value,
    };
    return [...done, refusal];
  }, Promise.resolve([]));

/**
 * What the Node's own program does with each value it alone refuses
 * (`rootTooLong`, `CA_UNREADABLE`, and a readable `network.ca_file` that
 * holds the planted text, no certificate), and the root's processes still
 * running after them.
 * @param {Guarded} fixture @param {Readonly<{ base: string; config: string }>} file
 */
const nodeOnlyRefusals = async (fixture, { base, config }) => {
  await withSetting(config, base, rootTooLong(fixture));
  const tooLong = exitOf(await nodeItself(fixture));
  await withSetting(config, base, CA_UNREADABLE);
  const caUnreadable = exitOf(await nodeItself(fixture));
  const notPem = join(fixture.root, "not-a-certificate.pem");
  await writeFile(notPem, `${PLANTED}\n`);
  await withSetting(config, base, [
    "network",
    "ca_file",
    JSON.stringify(notPem),
  ]);
  const caNotPem = exitOf(await nodeItself(fixture));
  return {
    caNotPem,
    caUnreadable,
    rootTooLong: tooLong,
    running: rootProcesses(fixture),
  };
};

/**
 * The Node's active-Session cap, from `maia node status`.
 * @param {Guarded} fixture @param {string} [profile]
 */
const capOf = async (fixture, profile) =>
  at(
    await cli(fixture, [
      ...(profile === undefined ? [] : ["--profile", profile]),
      "node",
      "status",
    ]),
    ["admissionCaps", "maximumActiveSessions"],
  );

/**
 * The paths under the root, relative to it, of every file named `name`.
 * @param {Guarded} fixture @param {string} name
 */
const filesNamed = (fixture, name) =>
  readdirSync(fixture.root, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.name === name)
    .map((entry) =>
      join(entry.parentPath, entry.name).slice(fixture.root.length + 1),
    );

/**
 * Starts the second profile's Node beside the running one, reads its PID
 * and cap and where each profile keeps its database and the port file it
 * serves on, then
 * stops it.
 * @param {Guarded} fixture
 */
const otherProfile = async (fixture) => {
  const other = await startDocumented(fixture, PROFILE);
  const pid = at(await cli(fixture, ["status"]), ["pid"]);
  const cap = await capOf(fixture, PROFILE);
  const databases = filesNamed(fixture, "maia.sqlite");
  const ports = filesNamed(fixture, "loopback-port");
  await stopped(fixture, other);
  return { cap, databases, pid, ports, profilePid: other.pid };
};

/**
 * Waits for `session` to go idle; a wait that fails stops the run.
 * @param {Guarded} fixture @param {string} session
 */
const idleWithin = async (fixture, session) => {
  const idle = ["--activity", "idle", "--timeout", "60s"];
  const waited = await runProgram(fixture, [
    "maia",
    "--json",
    "session",
    "wait",
    session,
    ...idle,
  ]);
  if (waited.code !== 0)
    throw new StoryFailure(
      `maia session wait --activity idle exited ${String(waited.code)}: ${waited.stderr.slice(-400)}`,
    );
};

/**
 * One Session in the Node's first Project, idle after its first answer.
 * @param {Guarded} fixture @param {ReadonlyArray<string>} placement
 */
const idleSession = async (fixture, placement) => {
  const projects = at(await cli(fixture, ["project", "list"]), ["items"]);
  const project = textAt(projects, ["0", "id"]);
  const created = await cli(fixture, [
    "session",
    "create",
    "--project",
    project,
    ...placement,
    "--harness",
    "codex-cli",
    "--text",
    "Reply with one word.",
  ]);
  await idleWithin(fixture, textAt(created, ["items", "0", "sessionId"]));
};

/**
 * One Session on the Node whose cap is one (`idleSession`), then what
 * `maia session placement show` says of a second.
 * @param {Guarded} fixture @param {ReadonlyArray<string>} placement
 */
const atCap = async (fixture, placement) => {
  await idleSession(fixture, placement);
  return cli(fixture, [
    "session",
    "placement",
    "show",
    "--harness",
    "codex-cli",
  ]);
};

/**
 * The settings beyond a user's default the cap step needs, so the cap
 * alone refuses the Session `atCap` asks about: the load limit off on a
 * crowded host, host authority where the sandbox cannot run. `written`
 * goes into `config.toml`; `applied` names each for the run's record.
 * @param {boolean} crowded @param {boolean} sandbox
 */
const beyondDefault = (crowded, sandbox) => ({
  applied: [
    ...(crowded ? [LOAD_LIMIT_OFF] : []),
    ...(sandbox ? [] : [HOST_AUTHORITY]),
  ],
  written: [...(crowded ? [LOAD_OFF] : []), ...(sandbox ? [] : [AUTHORITY_ON])],
});

/**
 * What the last start ran with: the `network.ca_file` line of
 * `config.toml` and `NODE_EXTRA_CA_CERTS`.
 * @param {string} config @param {Readonly<Record<string, string | undefined>>} environment
 */
const lastStartOf = async (config, environment) => ({
  caFile: /^ca_file = (.*)$/mu.exec(await readFile(config, "utf8"))?.[1],
  extraCaCerts: environment.NODE_EXTRA_CA_CERTS,
});

/**
 * The cap through three starts: set, then read at start; changed while
 * the Node runs, then read again; then read at the next start, which runs
 * with the old cap variable and `NODE_EXTRA_CA_CERTS` over a certificate
 * file the Node cannot read, with the settings `beyondDefault` needs;
 * `applied` names them. Keeps the running Node in `state`.
 * @param {Guarded} fixture @param {{ node?: RunningNode }} state
 * @param {Readonly<{ base: string; config: string; sandbox: boolean }>} file
 */
const capSteps = async (fixture, state, { base, config, sandbox }) => {
  const { applied, written } = beyondDefault(crowdedHost(), sandbox);
  await withSetting(config, base, ["node", "max_active_sessions", String(CAP)]);
  const first = await startDocumented(fixture);
  state.node = first;
  const started = await capOf(fixture);
  await withSetting(
    config,
    base,
    ["node", "max_active_sessions", String(LAST_CAP)],
    ...written,
    CA_UNREADABLE,
  );
  const whileRunning = await capOf(fixture);
  state.node = undefined;
  await stopped(fixture, first);
  const environment = {
    ...fixture.environment,
    ["MAIA_NODE_MAX_ACTIVE_SESSIONS"]: String(LEGACY_CAP),
    ["NODE_EXTRA_CA_CERTS"]: CA_BUNDLE,
  };
  const withVariables = { ...fixture, environment };
  state.node = await startDocumented(withVariables);
  const lastStart = await lastStartOf(config, environment);
  const profiles = await otherProfile(withVariables);
  const placement = sandbox ? ["--base", "HEAD"] : ["--host-authority"];
  const saturated = await atCap(fixture, placement);
  return { applied, lastStart, profiles, saturated, started, whileRunning };
};

/**
 * The first start, on the default settings: the cap, the ports and
 * processes of the running Node and whether its sandbox runs, then setup
 * by digest; the Node stops after. Keeps it in `state` while it runs.
 * @param {Guarded} fixture @param {{ node?: RunningNode }} state
 */
const firstStart = async (fixture, state) => {
  const running = await startDocumented(fixture);
  state.node = running;
  const defaultCap = await capOf(fixture);
  const { open: listeningUp } = await listening(fixture);
  const runningUp = rootProcesses(fixture);
  const sandbox = await sandboxRuns(fixture);
  const setup = await setupByDigest(fixture);
  state.node = undefined;
  await stopped(fixture, running);
  return { defaultCap, listeningUp, runningUp, sandbox, setup };
};

/** What the run sets, as the verifier reads it from the record. */
const SET = {
  cap: CAP,
  lastCap: LAST_CAP,
  legacyCap: LEGACY_CAP,
  planted: PLANTED,
  profile: PROFILE,
};

/**
 * The steps of one run: the first start (`firstStart`), the bad settings,
 * `maia-node`'s own help (`groupHelp`), then the cap's starts
 * (`capSteps`). Resolves with the record the
 * verifier reads and the settings the cap step used, keeping the running
 * Node in `state` so a failure can stop it.
 * @param {Guarded} fixture @param {{ node?: RunningNode }} state
 */
const settingsSteps = async (fixture, state) => {
  const config = join(fixture.root, "maia-home", "config.toml");
  const file = { base: await readFile(config, "utf8"), config };
  const { sandbox, ...first } = await firstStart(fixture, state);
  const refused = await refusals(fixture, file);
  const nodeOnly = await nodeOnlyRefusals(fixture, file);
  const help = await groupHelp(fixture, {
    ...file,
    broken: `${file.base}[${PLANTED}\n`,
  });
  const { applied, ...caps } = await capSteps(fixture, state, {
    ...file,
    sandbox,
  });
  const record = join(fixture.root, "node-settings-run.json");
  const run = { ...SET, ...first, ...caps, config, help, nodeOnly, refused };
  await writeFile(record, JSON.stringify(run));
  return { applied, record };
};

/**
 * One run on a fresh root whose Node was never set up (`settingsSteps`),
 * then the verifier. The published packages run a default Node, the
 * runtime folder aside, plus each setting the cap step had to use
 * (`capSteps`); this checkout's build keeps the fixture's settings, which
 * leave the cap at its default. Resolves with the
 * milliseconds from the first start to the verifier's pass.
 * @param {import("./measure.mjs").Options["product"]} product
 * @returns {Promise<{ ms: number; settings: ReadonlyArray<string> }>}
 */
const settingsOnce = async (product) => {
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
    const { applied, record } = await settingsSteps(fixture, state);
    await runVerifier(fixture, STORY, { ["MAIA_BENCH_EXPECTED"]: record });
    return {
      ms: Date.now() - began,
      settings: [...new Set([...settings, ...applied])],
    };
  } finally {
    await tearDown(fixture, state.node);
  }
};

/** The node-settings KPI: `runs` runs, each on its own fresh root (`settingsOnce`). */
export const nodeSettings = verifiedRuns(
  {
    note: "each run is a fresh root whose Node was never set up; maia setup --config applies a file by its plan's digest after a changed digest is refused; a bad value of each documented key stops maia node start, maia status and maia-node itself; a cap takes effect at start, not while the Node runs, and wins over the old variable at the next start; a second profile's Node reads the same file; one Session fills a cap of one; maia-node answers a command group's --help and a leading --json, and a group's --help never reads a broken config.toml; the clock runs from the first maia node start to the verifier's pass",
    series: "settings",
    story: STORY,
  },
  settingsOnce,
);
