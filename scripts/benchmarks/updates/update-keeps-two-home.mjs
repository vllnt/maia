import { spawn } from "node:child_process";
import { once } from "node:events";
import {
  chmod,
  copyFile,
  mkdir,
  readFile,
  rename,
  symlink,
  unlink,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import process from "node:process";

import { maiaNode } from "./release-channels.mjs";

/**
 * The update-keeps-two story's later phases, after the update: each puts
 * the home in a state a user's machine reaches, then runs the `maia-node`
 * command whose clean-up must keep, or remove, the middle release because
 * of that state alone. The selection stays the target, with the oldest
 * release before it, so no other rule keeps the middle one.
 *
 * - a pinned runtime: the middle release's tree holds the Node.js a switch
 *   runs on, as the Desktop app pins the runtime of an older version;
 * - a running process whose command line names the middle release's tree;
 * - a failed update, whose clean-up still runs;
 * - the restore point a switch to the middle release leaves when it stops
 *   before it selects it, then that restore point as a symbolic link, which
 *   the clean-up cannot trust, and a removal's leftover folder.
 *
 * @typedef {import("../harness/measure-node.mjs").Guarded} Guarded
 * @typedef {Readonly<{ arguments: ReadonlyArray<string>; error?: string; result?: Readonly<Record<string, unknown>> }>} Step one `maia-node` command and its JSON result, or the error it failed with
 * @typedef {Readonly<{ middle: string; oldest: string; target: string }>} Releases
 */

export const PROFILE = "default";

/** The build of a canary no registry publishes, which an update cannot fetch. */
const UNPUBLISHED_BUILD = 999_999;

/** The nonce of the removal leftover the story leaves, in hexadecimal as a removal names it. */
const LEFTOVER_NONCE = "5eed";

/** A canary of the target's version that no registry publishes. @param {string} target */
export const unpublished = (target) =>
  target.replace(/\.\d+$/u, `.${String(UNPUBLISHED_BUILD)}`);

/** The leftover folder a removal of `version` cut short leaves. @param {string} version */
export const leftoverOf = (version) => `.removing-${version}-${LEFTOVER_NONCE}`;

/** The fixture's Maia home. @param {Guarded} fixture */
export const homeOf = (fixture) => {
  const home = fixture.environment.MAIA_HOME;
  if (home === undefined) throw new Error("the fixture names no Maia home");
  return home;
};

/**
 * One `maia-node` command and its result, in the fixture's environment or
 * `environment`; a failure fails the story.
 * @param {Guarded} fixture @param {ReadonlyArray<string>} arguments_ @param {NodeJS.ProcessEnv} [environment]
 * @returns {Promise<Step>}
 */
export const ranStep = async (fixture, arguments_, environment) => ({
  arguments: arguments_,
  result: await maiaNode(fixture, arguments_, environment),
});

/** `release use <version>` on the story's profile, confirmed. @param {string} version */
const use = (version) => [
  "release",
  "use",
  version,
  "--profile",
  PROFILE,
  "--yes",
];

/**
 * The middle release, installed again, then a switch to the oldest one run
 * on a Node.js inside the middle release's tree, then a switch back to the
 * target on the host's Node.js.
 * @param {Guarded} fixture @param {Releases} releases @returns {Promise<Step[]>}
 */
export const pinnedRuntime = async (fixture, { middle, oldest, target }) => {
  const installed = await ranStep(fixture, ["release", "install", middle]);
  const bin = join(homeOf(fixture), "versions", middle, "runtime", "bin");
  await mkdir(bin, { recursive: true });
  await copyFile(process.execPath, join(bin, "node"));
  await chmod(join(bin, "node"), 0o755);
  const pinned = {
    ...fixture.environment,
    ["PATH"]: `${bin}:${fixture.environment.PATH ?? ""}`,
  };
  return [
    installed,
    await ranStep(fixture, use(oldest), pinned),
    await ranStep(fixture, use(target)),
  ];
};

/**
 * The middle release, installed again, then an install of the target while
 * a process whose command line names the middle release's tree runs.
 * @param {Guarded} fixture @param {Releases} releases @returns {Promise<Step[]>}
 */
export const inUse = async (fixture, { middle, target }) => {
  const installed = await ranStep(fixture, ["release", "install", middle]);
  const user = spawn(
    "/bin/sh",
    [
      "-c",
      "sleep 600; :",
      "sh",
      join(homeOf(fixture), "versions", middle, "in-use"),
    ],
    { detached: true, stdio: "ignore" },
  );
  const ended = once(user, "exit");
  await once(user, "spawn");
  try {
    return [installed, await ranStep(fixture, ["release", "install", target])];
  } finally {
    process.kill(-Number(user.pid), "SIGTERM");
    await ended;
  }
};

/**
 * An update to a canary no registry publishes, which fails, and the status
 * after its clean-up.
 * @param {Guarded} fixture @param {Releases} releases @returns {Promise<Step[]>}
 */
export const failedUpdate = async (fixture, { target }) => {
  const arguments_ = [
    "release",
    "update",
    unpublished(target),
    "--profile",
    PROFILE,
    "--yes",
  ];
  const failed = await maiaNode(fixture, arguments_).then(
    () => ({ arguments: arguments_, error: "" }),
    (/** @type {unknown} */ error) => ({
      arguments: arguments_,
      error: error instanceof Error ? error.message : String(error),
    }),
  );
  return [failed, await ranStep(fixture, ["release", "status"])];
};

/**
 * `text`, the restore point the last switch wrote, as a switch from `from`
 * to `to` leaves it when it stops before it selects `to`.
 * @param {string} text @param {Readonly<{ from: string; to: string }>} switched
 */
export const interrupted = (text, { from, to }) =>
  text
    .split("\n")
    .map((line) => {
      if (line.startsWith("release=")) return `release=${from}`;
      return line.startsWith("to=") ? `to=${to}` : line;
    })
    .join("\n");

/**
 * The restore point, read and given back: `change` runs while
 * `.restore-point` names an interrupted switch to the middle release or is
 * a symbolic link to it, and the last switch's own file comes back after.
 * @param {Guarded} fixture @param {Releases} releases
 */
const restorePoint = async (fixture, { middle, target }) => {
  const path = join(homeOf(fixture), ".restore-point");
  const written = await readFile(path, "utf8");
  await writeFile(path, interrupted(written, { from: target, to: middle }), {
    mode: 0o600,
  });
  const aside = `${path}.story`;
  return {
    linked: async () => {
      await rename(path, aside);
      await symlink(aside, path);
    },
    restored: async () => {
      await unlink(path);
      await rename(aside, path);
      await writeFile(path, written, { mode: 0o600 });
    },
  };
};

/**
 * The middle release, installed again; an install of the target while the
 * restore point names an interrupted switch to it, then while the restore
 * point is a symbolic link; then, with the last switch's restore point back
 * and a removal's leftover in `versions/`, a last install and the status.
 * @param {Guarded} fixture @param {Releases} releases @returns {Promise<Step[]>}
 */
export const restoredPoint = async (fixture, releases) => {
  const install = (/** @type {string} */ version) =>
    ranStep(fixture, ["release", "install", version]);
  const installed = await install(releases.middle);
  const point = await restorePoint(fixture, releases);
  const named = await install(releases.target);
  await point.linked();
  const linked = await install(releases.target);
  await point.restored();
  const leftover = join(
    homeOf(fixture),
    "versions",
    leftoverOf(releases.middle),
  );
  await mkdir(leftover, { mode: 0o700 });
  await writeFile(join(leftover, "part"), "a removal cut short\n");
  const swept = await install(releases.target);
  return [
    installed,
    named,
    linked,
    swept,
    await ranStep(fixture, ["release", "status"]),
  ];
};
