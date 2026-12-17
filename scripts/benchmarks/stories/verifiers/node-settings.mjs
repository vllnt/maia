import { readFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";

import {
  activeGrant,
  environment,
  expect,
  read,
  receipts,
  unsupported,
  verify,
} from "../verify.mjs";

/**
 * What the runner did, from the record it writes (`MAIA_BENCH_EXPECTED`, a
 * JSON file): the caps it set and the ones the Node read, the count of
 * ports and processes a running Node had, the plainly fake value it
 * planted, each bad setting with what `maia node start`, `maia status` and
 * `maia-node` did with it, the values the Node alone refuses, the second
 * profile's Node, the placement at the cap, and the setup it applied by
 * digest after a plan with a changed digest, and what `maia-node` said to
 * each command group's `--help` and a leading `--json`.
 * @typedef {Readonly<{ code: unknown; output: string; timedOut: unknown }>} Exit
 * @typedef {Readonly<{ cli: Exit; key: string; listening: unknown; node: Exit; ports: unknown; running: unknown; status: Exit; value: string }>} Refusal
 * @typedef {Readonly<{ afterTamper: Readonly<{ connections: unknown; projects: unknown }>; appliedDigest: unknown; digest: unknown; previewed: unknown; project: unknown; slots: unknown; tampered: Exit }>} Setup
 * @typedef {Readonly<{ caNotPem: Exit; caUnreadable: Exit; rootTooLong: Exit; running: unknown }>} NodeOnly
 * @typedef {Readonly<{ caFile?: unknown; extraCaCerts?: unknown }>} LastStart
 * @typedef {Readonly<{ code: unknown; stderr: string; stdout: string }>} Said
 * @typedef {Readonly<{ broken: Readonly<{ help: Said; status: Said }>; groups: Readonly<{ release: Said; state: Said }>; leading: Said; trailing: Said }>} Help
 * @typedef {Readonly<{ cap: unknown; databases: ReadonlyArray<string>; pid: unknown; ports: ReadonlyArray<string>; profilePid: unknown }>} Profiles
 * @typedef {Readonly<{ ready?: unknown; refusal?: Readonly<{ code?: unknown; measured?: unknown; required?: unknown; saturation?: unknown }> }>} Placement
 * @typedef {Readonly<{ cap: unknown; config: string; defaultCap: unknown; help: Help; lastCap: unknown; lastStart?: LastStart; legacyCap: unknown; listeningUp: unknown; nodeOnly: NodeOnly; planted: string; profile: string; profiles: Profiles; refused: ReadonlyArray<Refusal>; runningUp: unknown; saturated?: Placement; setup: Setup; started: unknown; whileRunning: unknown }>} Run
 */

/**
 * A reply read as the fields this verifier checks.
 * @template T @param {unknown} reply @returns {T}
 */
const as = (reply) => /** @type {T} */ (reply);

/** Whether `value` holds a number. @param {unknown} value @returns {value is number} */
const isNumber = (value) => typeof value === "number";

/** Whether `value` holds a non-empty string. @param {unknown} value @returns {value is string} */
const isText = (value) => typeof value === "string" && value !== "";

/** The exit code of a CLI or a Node that refuses its configuration. */
const CONFIG_REFUSED = 70;
/** The exit code of a piped plan that does not match its digest. */
const PLAN_REFUSED = 64;
/** The documented defaults of `max_active_sessions` and `default_account_sessions`. */
const DEFAULT_CAP = 8;
const DEFAULT_SLOTS = 2;

/** Every key the two settings pages document, as `table.key`. */
const DOCUMENTED = [
  ...[
    "auto_resume_limit",
    "compile_cache",
    "default_account_sessions",
    "editor_arguments",
    "editor_command",
    "headless_approvals",
    "headroom_enabled",
    "host_authority",
    "max_active_sessions",
    "max_load_per_cpu",
    "min_disk_free_gib",
    "min_disk_free_percent",
    "min_memory_available_percent",
    "panel_origin",
    "port_range",
    "secret_store",
    "turn_attachment_max_bytes",
    "turn_attachment_types",
    "warn_memory_available_percent",
  ].map((key) => `node.${key}`),
  "log.level",
  "network.ca_file",
  "network.https_proxy",
  "runtime.root",
  "telemetry.enabled",
];

/** @returns {Run} */
const recorded = () => {
  const path = environment("MAIA_BENCH_EXPECTED");
  if (path === undefined)
    unsupported("no record of the run names the settings it changed");
  /** @type {Run} */
  const run = JSON.parse(readFileSync(path, "utf8"));
  return run;
};

/**
 * Whether `output` names `key` on a line of the file, as
 * `config.toml:<line>: <key>:`.
 * @param {string} output @param {string} key
 */
const namesKeyAndLine = (output, key) =>
  new RegExp(`config\\.toml:\\d+: ${key.replaceAll(".", "\\.")}:`, "u").test(
    output,
  );

/**
 * One program's refusal of a bad setting: it ended before its deadline,
 * exit 70, the key named with its line and, the config file's path aside,
 * neither the value nor the planted text.
 * @param {Run} run @param {Refusal} refusal @param {"cli" | "node" | "status"} who
 */
const refusedBy = ({ config, planted }, refusal, who) => {
  const name = {
    cli: "maia node start",
    node: "maia-node",
    status: "maia status",
  }[who];
  const { code, output, timedOut } = refusal[who];
  const { key, value } = refusal;
  expect(
    timedOut === false,
    `${name} with a bad ${key} still ran at its deadline`,
  );
  expect(
    code === CONFIG_REFUSED,
    `${name} with a bad ${key} exited ${String(code)}, not ${String(CONFIG_REFUSED)}`,
  );
  expect(
    namesKeyAndLine(output, key),
    `${name}'s refusal of a bad ${key} does not name the key and its line`,
  );
  const shown = output.replaceAll(config, "");
  expect(
    !shown.includes(value) && !shown.includes(planted),
    `${name}'s refusal of a bad ${key} prints its value`,
  );
};

/**
 * After a refusal, no Node port the root names accepted a connection,
 * where a running Node's did, and no process of the root still ran, where
 * a running Node's did; a root that names no port proves nothing.
 * @param {Run} run @param {Refusal} refusal
 */
const nothingLeft = ({ listeningUp, runningUp }, refusal) => {
  expect(
    isNumber(listeningUp) && listeningUp > 0,
    "the run saw no port of the running Node, so it cannot tell that none listens",
  );
  expect(
    isNumber(runningUp) && runningUp > 0,
    "the run saw no process of the running Node, so it cannot tell that none runs",
  );
  expect(
    isNumber(refusal.ports) && refusal.ports > 0,
    `after a bad ${refusal.key}, the root names no Node port, so the run cannot tell that none listens`,
  );
  expect(
    refusal.listening === 0,
    `after a bad ${refusal.key}, ${String(refusal.listening)} Node port(s) under the root accept a connection`,
  );
  expect(
    refusal.running === 0,
    `after a bad ${refusal.key}, ${String(refusal.running)} process(es) of the root still run`,
  );
};

/**
 * A bad value of every documented key, and an unknown key,
 * each tried once, stopped the CLI and the Node itself (`refusedBy`) and
 * left nothing running (`nothingLeft`).
 * @param {Run} run
 */
const refusedBadSettings = (run) => {
  const { planted, refused } = run;
  const pairs = new Set(refused.map(({ key, value }) => `${key}=${value}`));
  expect(pairs.size === refused.length, "the run tried a bad setting twice");
  const keys = new Set(refused.map(({ key }) => key));
  const untried = DOCUMENTED.filter((key) => !keys.has(key));
  expect(untried.length === 0, `the run tried no bad ${untried.join(", ")}`);
  expect(
    [...keys].some((key) => !DOCUMENTED.includes(key)),
    "the run tried no unknown key",
  );
  expect(
    refused.some(({ value }) => value === planted),
    "the run tried no bare word that is no TOML value",
  );
  refused.forEach((refusal) => {
    refusedBy(run, refusal, "cli");
    refusedBy(run, refusal, "status");
    refusedBy(run, refusal, "node");
    nothingLeft(run, refusal);
  });
};

/**
 * The Node's own refusal, at start, of a value the schema takes: exit 70
 * before its deadline, the key named, the planted text never printed.
 * @param {Run} run @param {Readonly<{ exit: Exit; key: string; what: string }>} refusal
 */
const refusedAtStart = ({ planted }, { exit, key, what }) => {
  expect(
    exit.timedOut === false,
    `maia-node with ${what} still ran at its deadline`,
  );
  expect(
    exit.code === CONFIG_REFUSED,
    `maia-node with ${what} exited ${String(exit.code)}, not ${String(CONFIG_REFUSED)}`,
  );
  expect(
    exit.output.includes(key),
    `maia-node's refusal of ${what} does not name ${key}`,
  );
  expect(
    !exit.output.includes(planted),
    `maia-node's refusal of ${what} prints its value`,
  );
};

/**
 * A root too long for the socket, a certificate file the Node cannot read
 * and one that holds no certificate each stopped the Node at start
 * (`refusedAtStart`), and none left a process of the root running.
 * @param {Run} run
 */
const refusedNodeOnly = (run) => {
  const { caNotPem, caUnreadable, rootTooLong, running } = run.nodeOnly;
  refusedAtStart(run, {
    exit: rootTooLong,
    key: "runtime.root",
    what: "a root too long for its socket",
  });
  refusedAtStart(run, {
    exit: caUnreadable,
    key: "network.ca_file",
    what: "a certificate file it cannot read",
  });
  refusedAtStart(run, {
    exit: caNotPem,
    key: "network.ca_file",
    what: "a certificate file that holds no certificate",
  });
  expect(
    running === 0,
    `after the values the Node alone refuses, ${String(running)} process(es) of the root still run`,
  );
};

/**
 * The cap through three starts: a Node with no `[node]` key has the
 * documented defaults; the cap the run set took effect at start; the one
 * written while the Node ran did not; and the next start read the file
 * again, over the old `MAIA_NODE_MAX_ACTIVE_SESSIONS`, and started despite
 * a certificate file it cannot read, as its environment holds
 * `NODE_EXTRA_CA_CERTS`.
 * @param {Run} run @param {Readonly<{ defaultAccountSessions?: unknown; maximumActiveSessions?: unknown }>} caps
 */
const readAtStart = (run, caps) => {
  const { cap, defaultCap, lastCap, legacyCap, started, whileRunning } = run;
  expect(
    defaultCap === DEFAULT_CAP && caps.defaultAccountSessions === DEFAULT_SLOTS,
    `a Node with no such keys has a cap of ${String(defaultCap)} and ${String(caps.defaultAccountSessions)} account slots, not ${String(DEFAULT_CAP)} and ${String(DEFAULT_SLOTS)}`,
  );
  expect(
    isNumber(cap) && cap !== DEFAULT_CAP,
    "the run set the cap the Node already had, so it proves nothing",
  );
  expect(
    started === cap,
    `the Node read a cap of ${String(started)} at start, not the ${String(cap)} its config.toml set`,
  );
  expect(
    whileRunning === cap,
    `the running Node took the cap of ${String(whileRunning)} written after its start, not the ${String(cap)} it read at start`,
  );
  expect(
    isNumber(lastCap) &&
      isNumber(legacyCap) &&
      ![cap, DEFAULT_CAP, legacyCap].includes(lastCap),
    "the last start's cap is one the Node had or the variable asks for, so it proves nothing",
  );
  expect(
    caps.maximumActiveSessions === lastCap,
    `after a restart with MAIA_NODE_MAX_ACTIVE_SESSIONS=${String(legacyCap)}, the Node's cap is ${String(caps.maximumActiveSessions)}, not the ${String(lastCap)} its config.toml set`,
  );
};

/**
 * The last start ran with a `network.ca_file` the Node cannot read, a
 * path under the planted folder, and `NODE_EXTRA_CA_CERTS` set: the Node
 * started (`readAtStart` read its cap) as the variable wins.
 * @param {Run} run
 */
const startedOverCaFile = ({ lastStart, planted }) => {
  const { caFile, extraCaCerts } = lastStart ?? {};
  expect(
    isText(caFile) && caFile.includes(planted) && isText(extraCaCerts),
    `the last start ran with network.ca_file ${String(caFile)} and NODE_EXTRA_CA_CERTS ${String(extraCaCerts)}, not a file it cannot read under the variable`,
  );
};

/**
 * Whether `paths` name one file in each of two folders right under the
 * root, and which folders.
 * @param {ReadonlyArray<string>} paths
 */
const twoFolders = (paths) => {
  const folders = new Set(
    paths
      .map((path) => path.split("/"))
      .filter((parts) => parts.length === 2 && parts[0] !== "")
      .map(([folder]) => folder),
  );
  return { folders, held: paths.length === 2 && folders.size === 2 };
};

/**
 * The second profile's Node ran beside the default one, read the same
 * `config.toml`, and each profile kept its database and its port file in its
 * own folder right under `runtime.root`.
 * @param {Run} run
 */
const ownProfile = ({ lastCap, profile, profiles }) => {
  const { cap, databases, pid, ports, profilePid } = profiles;
  expect(
    isNumber(pid) && isNumber(profilePid) && pid !== profilePid,
    `the ${profile} profile reached no Node of its own beside the default one`,
  );
  expect(
    cap === lastCap,
    `the ${profile} profile's Node has a cap of ${String(cap)}, not the ${String(lastCap)} the shared config.toml set`,
  );
  const kept = twoFolders(databases);
  const served = twoFolders(ports);
  expect(
    kept.held &&
      served.held &&
      [...kept.folders].every((folder) => served.folders.has(folder)),
    `the two profiles keep no database and port file each in their own folder under runtime.root: ${JSON.stringify({ databases, ports })}`,
  );
};

/**
 * With one Session on a Node whose cap is one, placement refuses a second
 * as the cap: `saturated` with no `saturation`, one active of one.
 * @param {Run} run
 */
const heldCap = ({ lastCap, saturated }) => {
  const { ready, refusal } = saturated ?? {};
  expect(
    ready === false &&
      refusal?.code === "saturated" &&
      refusal.saturation === undefined,
    `with one Session on a Node whose cap is ${String(lastCap)}, placement answers ${JSON.stringify(saturated)}, not the cap's refusal`,
  );
  expect(
    refusal.measured === 1 && refusal.required === lastCap,
    `the cap's refusal counts ${String(refusal.measured)} active of ${String(refusal.required)}, not 1 of ${String(lastCap)}`,
  );
};

/**
 * The CLI refused the previewed plan with one digit of its digest changed
 * before setup created anything: no account and no Project then, and one
 * of each on the Node now. The Node's confirmation names the input
 * digest of the preview the run read, which covers the actor, the
 * command, the requested cap and the CLIs the Node found; the plan's
 * digest, its executors, Project, steps and grants stay in the CLI.
 * @param {Setup} setup
 */
const refusedTamper = ({
  afterTamper,
  appliedDigest,
  digest,
  previewed,
  tampered,
}) => {
  expect(
    tampered.code === PLAN_REFUSED && tampered.output.includes("digest"),
    `a plan with a changed digest exited ${String(tampered.code)}, not a digest refusal`,
  );
  expect(
    afterTamper.connections === 0 && afterTamper.projects === 0,
    "a plan with a changed digest created an account or a Project",
  );
  expect(isText(digest), "the run recorded no digest of the plan it changed");
  expect(
    isText(previewed) && appliedDigest === previewed,
    "the Node confirmed an input other than the one the run previewed",
  );
  expect(
    receipts("connection.create") === 1 && receipts("project.register") === 1,
    "the Node holds no single account and Project creation",
  );
};

/**
 * The account holds an active grant to the Project.
 * @param {unknown} connection @param {Readonly<{ id: string; name: unknown }>} project
 */
const granted = (connection, { id, name }) => {
  expect(isText(connection), "the codex-cli account has no connection ID");
  expect(
    activeGrant(connection, id),
    `the codex-cli account holds no active grant to the Project ${String(name)}`,
  );
};

/**
 * The setup file took effect through the plan the run previewed, after
 * the CLI refused it with a changed digest (`refusedTamper`): the Node
 * holds one account of the agent with the file's Session slots, not the
 * default, the plan's Project, and the account's grant to it.
 * @param {Setup} setup @param {unknown} defaultSlots
 */
const appliedByDigest = (setup, defaultSlots) => {
  refusedTamper(setup);
  const { project, slots } = setup;
  expect(isText(project), "the run recorded no Project name of the plan");
  expect(
    isNumber(slots) && slots !== defaultSlots,
    "the setup file asks for the default Session slots, so it proves nothing",
  );
  /** @type {ReadonlyArray<{ connectionId?: unknown; executor?: unknown; maxConcurrentSessions?: unknown }>} */
  const listed = as(read("connection", "list").items);
  const accounts = listed.filter(({ executor }) => executor === "codex-cli");
  expect(accounts.length === 1, "the Node holds no single codex-cli account");
  expect(
    accounts[0]?.maxConcurrentSessions === slots,
    `the codex-cli account has ${String(accounts[0]?.maxConcurrentSessions)} Session slots, not the file's ${String(slots)}`,
  );
  /** @type {ReadonlyArray<{ id?: unknown; name?: unknown }>} */
  const projects = as(read("project", "list").items);
  const registered = projects.find(({ name }) => name === project);
  expect(
    isText(registered?.id),
    `the plan's Project ${project} is not registered`,
  );
  granted(accounts[0]?.connectionId, { id: registered.id, name: project });
};

/**
 * The lines under `heading` in a help text, up to the next blank line,
 * without their indent; none when the text has no such heading.
 * @param {string} text @param {string} heading
 */
const linesUnder = (text, heading) => {
  const lines = text.split("\n");
  const from = lines.indexOf(heading) + 1;
  if (from === 0) return [];
  const end = lines.indexOf("", from);
  return lines
    .slice(from, end === -1 ? undefined : end)
    .map((line) => line.trim());
};

/** The JSON value `text` holds, if it holds one. @param {string} text @returns {unknown} */
const jsonOf = (text) => {
  try {
    return JSON.parse(text);
  } catch {
    return;
  }
};

/** Whether every line names `group`'s commands, and there is one. @param {ReadonlyArray<unknown>} usage @param {string} group */
const usageOf = (usage, group) =>
  usage.length > 0 &&
  usage.every(
    (line) =>
      typeof line === "string" && line.startsWith(`maia-node ${group} `),
  );

/**
 * `maia-node <group> --help`: it exits 0 and prints that group's usage
 * lines and its command, no other group's.
 * @param {Said} said @param {string} group
 */
const groupHelped = (said, group) => {
  const asked = `maia-node ${group} --help`;
  expect(said.code === 0, `${asked} exited ${String(said.code)}, not 0`);
  expect(
    usageOf(linesUnder(said.stdout, "Usage:"), group),
    `${asked} printed usage lines that are not ${group}'s alone`,
  );
  const commands = linesUnder(said.stdout, "Implemented commands:");
  expect(
    commands.length === 1 && commands[0]?.startsWith(`${group} `) === true,
    `${asked} listed commands other than ${group}`,
  );
};

/**
 * `maia-node --json release status` answers as `maia-node release status
 * --json` does: exit 0 and the same `release.status` answer.
 * @param {Help} help
 */
const leadingJson = ({ leading, trailing }) => {
  const asked = "maia-node --json release status";
  expect(leading.code === 0, `${asked} exited ${String(leading.code)}, not 0`);
  /** @type {{ ok?: unknown; result?: { command?: unknown } } | undefined} */
  const answer = as(jsonOf(leading.stdout));
  expect(
    answer?.ok === true && answer.result?.command === "release.status",
    `${asked} printed no release.status answer`,
  );
  expect(
    trailing.code === 0 && isDeepStrictEqual(answer, jsonOf(trailing.stdout)),
    `${asked} answered unlike maia-node release status --json`,
  );
};

/**
 * Over a `config.toml` that is no TOML, `maia-node --json release --help`
 * never reads the file: it exits 0 with the release group's help as JSON
 * and nothing on standard error. `maia-node --json release status` reads
 * it and refuses.
 * @param {Help["broken"]} broken
 */
const brokenFileSkipped = ({ help, status }) => {
  const asked = "over a config.toml that is no TOML, maia-node --json release";
  expect(help.code === 0, `${asked} --help exited ${String(help.code)}, not 0`);
  expect(help.stderr === "", `${asked} --help printed on standard error`);
  /** @type {{ ok?: unknown; result?: { command?: unknown; usage?: unknown } } | undefined} */
  const answer = as(jsonOf(help.stdout));
  const usage = answer?.result?.usage;
  expect(
    answer?.ok === true &&
      answer.result?.command === "help" &&
      Array.isArray(usage) &&
      usageOf(usage, "release"),
    `${asked} --help printed no help of the release group as JSON`,
  );
  expect(
    status.code === CONFIG_REFUSED,
    `${asked} status exited ${String(status.code)}, not ${String(CONFIG_REFUSED)}`,
  );
};

/**
 * `maia-node` itself, after the bad settings: each group's help (#605),
 * a leading `--json`, and a broken file that every command but help
 * reads.
 * @param {Run} run
 */
const answeredHelp = ({ help }) => {
  groupHelped(help.groups.release, "release");
  groupHelped(help.groups.state, "state");
  leadingJson(help);
  brokenFileSkipped(help.broken);
};

verify(import.meta.url, () => {
  const run = recorded();
  /** @type {{ admissionCaps?: { defaultAccountSessions?: unknown; maximumActiveSessions?: unknown } }} */
  const status = as(read("node", "status"));
  const caps = status.admissionCaps ?? {};
  readAtStart(run, caps);
  startedOverCaFile(run);
  refusedBadSettings(run);
  refusedNodeOnly(run);
  ownProfile(run);
  heldCap(run);
  appliedByDigest(run.setup, caps.defaultAccountSessions);
  answeredHelp(run);
});
