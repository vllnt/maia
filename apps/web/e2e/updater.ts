/**
 * TEST INFRASTRUCTURE. The Node reads the updater's records from two files in
 * its machine's state home (`$HOME/.local/state/maia`): the pause flag and
 * `update-state.json`. The test Node's HOME is its temporary root, so a spec
 * lays those files down and the Node answers `node.update.*` from them, with
 * no fake in the page's request path.
 */
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

/** The one record the updater holds: a Node named `here` that runs 0.4.0. */
export const UPDATER_NODE = {
  name: "here",
  reachedAt: "2026-11-20T09:30:00.000Z",
  version: "0.4.0",
} as const;

const stateDirectory = (root: string) => join(root, ".local", "state", "maia");

/** The flag file whose existence pauses updates; its text is the reason. */
export const pauseFileOf = (root: string) =>
  join(stateDirectory(root), "update-paused");

/** The key the updater files a record under: name, transport, install root and profile. */
const keyOf = (root: string) => `${UPDATER_NODE.name}|local|${root}|web-e2e`;

/** Lays down one recorded Node with a version and no pause, as a fresh updater would leave it after one update. */
export const seedUpdater = async (root: string) => {
  await mkdir(stateDirectory(root), { mode: 0o700, recursive: true });
  await rm(pauseFileOf(root), { force: true });
  await writeFile(
    join(stateDirectory(root), "update-state.json"),
    `${JSON.stringify({
      nodes: {
        [keyOf(root)]: {
          reachedAt: Date.parse(UPDATER_NODE.reachedAt),
          version: UPDATER_NODE.version,
        },
      },
    })}\n`,
    { mode: 0o600 },
  );
};
