import { spawnSync } from "node:child_process";
import process from "node:process";

import { inheritedEnvironment, labDigest } from "./record.mjs";

/** On Linux each lab Node runs as a transient systemd user service, in the `node` subgroup of its delegated cgroup: the Maia process host creates worker cgroups beside the Node's own (https://maia-os.vllnt.com/en/docs/maia-swarm/external-executors). */

/** Whether lab Nodes run in delegated user units on this platform. */
export const delegatesCgroups = process.platform === "linux";

/** The unit a lab Node runs in. @param {Readonly<{ profile: string }>} node */
export const labUnit = (node) => `maia-${node.profile}.service`;

/** The lab sshd's unit, named after the lab root's digest. @param {string} root */
export const labSshdUnit = (root) =>
  `maia-dev-lab-sshd-${labDigest(root)}.service`;

/** A lab Node's unit: its cgroup delegated to its `node` subgroup; a stop that sends SIGTERM to the Node alone, so it stops its own workers, and SIGKILL to the remaining processes once it exits or after 60 s, the lab's drain time. */
export const nodeUnitProperties = [
  "Delegate=yes",
  "DelegateSubgroup=node",
  "KillMode=mixed",
  "TimeoutStopSec=60",
];

/** The lab sshd's unit: a stop ends sshd and every session it accepted, an idle bridge too, with SIGTERM, then SIGKILL after 10 s. */
export const sshdUnitProperties = [
  "KillMode=control-group",
  "TimeoutStopSec=10",
];

/** @typedef {Readonly<{ command: ReadonlyArray<string>; directory: string; environment: Readonly<NodeJS.ProcessEnv>; log: string; properties: ReadonlyArray<string>; unit: string }>} UnitLaunch */

/** Runs systemctl or systemd-run, which find the user manager through XDG_RUNTIME_DIR. @param {string} command @param {ReadonlyArray<string>} arguments_ */
const manager = (command, arguments_) => {
  const result = spawnSync(command, ["--user", ...arguments_], {
    encoding: "utf8",
    env: {
      ...inheritedEnvironment(process.env),
      ["XDG_RUNTIME_DIR"]: process.env.XDG_RUNTIME_DIR,
    },
  });
  const failure =
    result.status === 0
      ? undefined
      : (result.error?.message ?? result.stderr.trim().split("\n")[0] ?? "");
  // A command that could not start (none on this host) has no output.
  return {
    failure,
    output: result.error === undefined ? result.stdout.trim() : "",
  };
};

/** systemd-run's arguments for a lab process: its unit properties; output appended to the lab's log; and `env -i`, so the process gets the lab's environment and none of the manager's. @param {UnitLaunch} launch */
export const unitArguments = ({
  command,
  directory,
  environment,
  log,
  properties,
  unit,
}) => [
  ..."--quiet --collect --expand-environment=no --property=Type=exec".split(
    " ",
  ),
  ...properties.map((property) => `--property=${property}`),
  `--unit=${unit}`,
  `--property=StandardOutput=append:${log}`,
  `--property=StandardError=append:${log}`,
  `--working-directory=${directory}`,
  ..."-- /usr/bin/env -i".split(" "),
  ...Object.entries(environment).flatMap(([name, value]) =>
    value === undefined ? [] : [`${name}=${value}`],
  ),
  ...command,
];

/** Starts the unit; systemd-run returns once its executable runs, and fails when no user manager answers. @param {UnitLaunch} launch */
export const startUnit = (launch) => {
  const { failure } = manager("systemd-run", unitArguments(launch));
  if (failure !== undefined) {
    throw new Error(
      `On Linux lab Nodes and the lab sshd run as systemd user units (a Node needs its delegated cgroup to launch anything), and systemd-run could not start ${launch.unit} (${failure}). Without a user manager, log in through a session that starts one, or run loginctl enable-linger, then run up again.`,
    );
  }
};

/** Whether a systemd user manager answers here; never off Linux. */
export const userManagerAnswers = () =>
  delegatesCgroups &&
  manager("systemctl", ["show", "--property=Version", "--value"]).failure ===
    undefined;

/** systemd's record of a unit: its ActiveState and the working folder it runs from, both empty for a unit that ended, which systemd then drops. @param {string} unit */
const unitRecord = (unit) => {
  const { failure, output } = manager("systemctl", [
    "show",
    "--property=ActiveState,WorkingDirectory",
    unit,
  ]);
  /** @type {Readonly<Record<string, string>>} */
  const fields = Object.fromEntries(
    output.split("\n").map((line) => {
      const [name = "", ...value] = line.split("=");
      return [name, value.join("=")];
    }),
  );
  return {
    directory: fields.WorkingDirectory ?? "",
    failure,
    state: fields.ActiveState ?? "",
  };
};

/** The unit's ActiveState, `inactive` for a unit that ended. @param {string} unit */
export const unitState = (unit) => {
  const { failure, state } = unitRecord(unit);
  return failure === undefined ? state : `unknown (${failure})`;
};

/** @param {string} unit */
export const unitEnded = (unit) =>
  ["failed", "inactive"].includes(unitState(unit));

/**
 * Whether the lab's own unit runs: `active` when systemd says it runs from
 * the folder the lab gave it, `ended` when inactive or failed.
 * Anything else throws before the lab starts or stops anything: a query that
 * failed, a unit between states, or an active unit that runs from another
 * folder, which another lab owns.
 * @param {string} unit @param {string} directory @returns {"active" | "ended"}
 */
export const ownUnitState = (unit, directory) => {
  const record = unitRecord(unit);
  if (record.failure !== undefined) {
    throw new Error(
      `The state of ${unit} is unknown (${record.failure}); nothing was started or stopped. Check that the systemd user manager answers (systemctl --user status); without one, log in through a session that starts one, or run loginctl enable-linger, then run the command again.`,
    );
  }
  if (["failed", "inactive"].includes(record.state)) return "ended";
  if (record.state !== "active") {
    throw new Error(
      `${unit} is ${record.state || "in no known state"}, neither active nor ended; nothing was started or stopped. Wait until systemctl --user status ${unit} shows it settled, then run the command again.`,
    );
  }
  if (record.directory !== directory) {
    throw new Error(
      `${unit} runs from ${record.directory || "no folder"}, not this lab's ${directory}, so another lab owns it; nothing was started or stopped. Run pnpm dev:lab down in the checkout that owns it.`,
    );
  }
  return "active";
};

/** Stops the unit, waits for every process in it to exit, and checks it ended. @param {string} unit */
export const stopUnit = (unit) => {
  if (unitEnded(unit)) return;
  const { failure } = manager("systemctl", ["stop", unit]);
  if (failure !== undefined) {
    throw new Error(`Stopping ${unit} failed: ${failure}`);
  }
  if (!unitEnded(unit)) {
    throw new Error(`${unit} did not stop; it still runs.`);
  }
};
