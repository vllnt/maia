import { readFileSync } from "node:fs";

import {
  environment,
  expect,
  read,
  receipts,
  unsupported,
  verify,
} from "../verify.mjs";

/**
 * What the runner did, from the record it writes (`MAIA_BENCH_EXPECTED`, a
 * JSON file): the cap it set and the one the Node read before, the count
 * of ports a running Node served on, the plainly fake value it planted, each
 * bad setting with what `maia node start`, `maia status` and `maia-node`
 * did with it, and the setup it applied by digest after a plan with a
 * changed digest.
 * @typedef {Readonly<{ code: unknown; output: string; timedOut: unknown }>} Exit
 * @typedef {Readonly<{ cli: Exit; key: string; listening: unknown; node: Exit; ports: unknown; status: Exit; value: string }>} Refusal
 * @typedef {Readonly<{ afterTamper: Readonly<{ connections: unknown; projects: unknown }>; appliedDigest: unknown; digest: unknown; previewed: unknown; project: unknown; slots: unknown; tampered: Exit }>} Setup
 * @typedef {Readonly<{ cap: unknown; config: string; defaultCap: unknown; listeningUp: unknown; planted: string; refused: ReadonlyArray<Refusal>; setup: Setup; started: unknown }>} Run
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
 * One program's refusal of a bad setting: it ended before its deadline,
 * exit 70, the key named and, the config file's path aside, neither the
 * value nor the planted text.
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
    output.includes(`${key}:`),
    `${name}'s refusal of a bad ${key} does not name the key`,
  );
  const shown = output.replaceAll(config, "");
  expect(
    !shown.includes(value) && !shown.includes(planted),
    `${name}'s refusal of a bad ${key} prints its value`,
  );
};

/**
 * Each of three or more distinct bad `[node]` settings stopped the CLI and
 * the Node itself (`refusedBy`), and after the CLI's start no Node port
 * the root names accepted a connection, where a running Node's did; a
 * root that names no port proves nothing.
 * @param {Run} run
 */
const refusedBadSettings = (run) => {
  const { listeningUp, refused } = run;
  const pairs = new Set(refused.map(({ key, value }) => `${key}=${value}`));
  expect(
    refused.length >= 3 && pairs.size === refused.length,
    "the run tried fewer than three distinct bad settings",
  );
  expect(
    isNumber(listeningUp) && listeningUp > 0,
    "the run saw no port of the running Node, so it cannot tell that none listens",
  );
  refused.forEach((refusal) => {
    expect(
      refusal.key.startsWith("node."),
      `${refusal.key} is no [node] setting`,
    );
    refusedBy(run, refusal, "cli");
    refusedBy(run, refusal, "status");
    refusedBy(run, refusal, "node");
    expect(
      isNumber(refusal.ports) && refusal.ports > 0,
      `after a bad ${refusal.key}, the root names no Node port, so the run cannot tell that none listens`,
    );
    expect(
      refusal.listening === 0,
      `after a bad ${refusal.key}, ${String(refusal.listening)} Node port(s) under the root accept a connection`,
    );
  });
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
  /** @type {ReadonlyArray<{ connectionId?: unknown; scope?: { id?: unknown; kind?: unknown }; state?: unknown }>} */
  const grants = as(read("connection", "grant", "list", "--project", id).items);
  expect(
    grants.some(
      ({ connectionId, scope, state }) =>
        connectionId === connection &&
        scope?.kind === "project" &&
        scope.id === id &&
        state === "active",
    ),
    `the codex-cli account holds no active grant to the Project ${String(name)}`,
  );
};

/**
 * The setup file took effect by its digest alone (`refusedTamper`): the
 * Node holds one account of the agent with the file's Session slots, not
 * the default, the plan's Project, and the account's grant to it.
 * @param {Setup} setup @param {unknown} defaultSlots
 */
const appliedByDigest = (setup, defaultSlots) => {
  refusedTamper(setup);
  const { project, slots } = setup;
  expect(isText(project), "the run recorded no Project name of the plan");
  expect(
    isNumber(slots) && isNumber(defaultSlots) && slots !== defaultSlots,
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
    typeof registered?.id === "string",
    `the plan's Project ${project} is not registered`,
  );
  granted(accounts[0]?.connectionId, { id: registered.id, name: project });
};

verify(import.meta.url, () => {
  const run = recorded();
  /** @type {{ admissionCaps?: { defaultAccountSessions?: unknown; maximumActiveSessions?: unknown } }} */
  const status = as(read("node", "status"));
  const caps = status.admissionCaps ?? {};
  expect(
    isNumber(run.cap) && isNumber(run.defaultCap) && run.defaultCap !== run.cap,
    "the run set the cap the Node already had, so it proves nothing",
  );
  expect(
    run.started === run.cap,
    `the Node read a cap of ${String(run.started)} at start, not the ${String(run.cap)} its config.toml set`,
  );
  expect(
    caps.maximumActiveSessions === run.cap,
    `after a restart the Node's cap is ${String(caps.maximumActiveSessions)}, not the ${String(run.cap)} its config.toml set`,
  );
  refusedBadSettings(run);
  appliedByDigest(run.setup, caps.defaultAccountSessions);
});
