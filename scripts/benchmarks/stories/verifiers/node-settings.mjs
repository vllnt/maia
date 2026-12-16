import { readFileSync } from "node:fs";

import { environment, expect, read, unsupported, verify } from "../verify.mjs";

/**
 * What the runner did, from the record it writes (`MAIA_BENCH_EXPECTED`, a
 * JSON file): the cap it set and the one the Node read before, the plainly
 * fake value it planted, each start with a bad setting, and the setup it
 * applied by digest after a plan with a changed digest.
 * @typedef {Readonly<{ code: number | null; key: string; output: string; status: number | null; value: string }>} Refusal
 * @typedef {Readonly<{ afterTamper: number; digest: string; project: string; slots: number; tampered: Readonly<{ code: number | null; output: string }> }>} Setup
 * @typedef {Readonly<{ cap: number; config: string; defaultCap: unknown; planted: string; refused: ReadonlyArray<Refusal>; setup: Setup; started: unknown }>} Run
 */

/**
 * A reply read as the fields this verifier checks.
 * @template T @param {unknown} reply @returns {T}
 */
const as = (reply) => /** @type {T} */ (reply);

/** The exit code of a Node that refuses its configuration. */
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
 * Each bad setting stopped the Node: its start and the status after it
 * exit 70, the output names the key, and, the config file's path aside,
 * never the value or the planted text.
 * @param {Run} run
 */
const refusedBadSettings = ({ config, planted, refused }) => {
  expect(refused.length >= 3, "the run tried fewer than three bad settings");
  refused.forEach(({ code, key, output, status, value }) => {
    expect(
      code === CONFIG_REFUSED,
      `maia node start with a bad ${key} exited ${String(code)}, not ${String(CONFIG_REFUSED)}`,
    );
    expect(
      status === CONFIG_REFUSED,
      `maia status after a bad ${key} exited ${String(status)}, not ${String(CONFIG_REFUSED)}`,
    );
    expect(
      output.includes(`${key}:`),
      `the refusal of a bad ${key} does not name the key`,
    );
    const shown = output.replaceAll(config, "");
    expect(
      !shown.includes(value) && !shown.includes(planted),
      `the refusal of a bad ${key} prints its value`,
    );
  });
};

/**
 * The setup file took effect by its digest alone: a changed digest was
 * refused before setup created anything, and the Node now holds one account
 * of the agent with the file's Session slots, not the default, and the
 * plan's Project.
 * @param {Setup} setup @param {unknown} defaultSlots
 */
const appliedByDigest = (setup, defaultSlots) => {
  expect(
    setup.tampered.code === PLAN_REFUSED &&
      setup.tampered.output.includes("digest"),
    `a plan with a changed digest exited ${String(setup.tampered.code)}, not a digest refusal`,
  );
  expect(
    setup.afterTamper === 0,
    "a plan with a changed digest created an account",
  );
  expect(
    setup.slots !== defaultSlots,
    "the setup file asks for the default Session slots, so it proves nothing",
  );
  /** @type {ReadonlyArray<{ executor?: unknown; maxConcurrentSessions?: unknown }>} */
  const listed = as(read("connection", "list").items);
  const accounts = listed.filter(({ executor }) => executor === "codex-cli");
  expect(accounts.length === 1, "the Node holds no single codex-cli account");
  expect(
    accounts[0]?.maxConcurrentSessions === setup.slots,
    `the codex-cli account has ${String(accounts[0]?.maxConcurrentSessions)} Session slots, not the file's ${String(setup.slots)}`,
  );
  /** @type {ReadonlyArray<{ name?: unknown }>} */
  const projects = as(read("project", "list").items);
  expect(
    projects.some(({ name }) => name === setup.project),
    `the plan's Project ${setup.project} is not registered`,
  );
};

verify(import.meta.url, () => {
  const run = recorded();
  /** @type {{ admissionCaps?: { defaultAccountSessions?: unknown; maximumActiveSessions?: unknown } }} */
  const status = as(read("node", "status"));
  const caps = status.admissionCaps ?? {};
  expect(
    typeof run.defaultCap === "number" && run.defaultCap !== run.cap,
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
