/**
 * TEST INFRASTRUCTURE. The Node reads the updater's records from files in
 * its profile's updater folder (`$HOME/.local/state/maia/profiles/<profile>`): the pause flag,
 * `update-state.json` and the policy word in `update-policy`. The test Node's
 * HOME is its temporary root, so a spec lays those files down and the Node
 * answers `node.update.*` from them, with no fake in the page's request path.
 * The Node writes the policy file itself when a page or a client sets it.
 */
import { randomUUID } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import type { LocalNodeClient } from "@maiaos/sdk";

/** The one record the updater holds: a Node named `here` that runs 0.4.0. */
export const UPDATER_NODE = {
  name: "here",
  reachedAt: "2026-11-20T09:30:00.000Z",
  version: "0.4.0",
} as const;

/** When the seeded updater last checked its channel. */
export const CHECKED_AT = "2026-11-25T06:00:00.000Z";

const stateDirectory = (root: string) =>
  join(root, ".local", "state", "maia", "profiles", "web-e2e");

/** The flag file whose existence pauses updates; its text is the reason. */
export const pauseFileOf = (root: string) =>
  join(stateDirectory(root), "update-paused");

/** The file that holds the policy word; with no file the updater applies `automatic`. */
const policyFileOf = (root: string) =>
  join(stateDirectory(root), "update-policy");

/** The policy word the Node wrote, or nothing when no policy was ever set. */
export const policyFileText = async (root: string) => {
  try {
    return await readFile(policyFileOf(root), "utf8");
  } catch {
    return;
  }
};

/** The key the updater files a record under: name, transport, install root and profile. */
const keyOf = (root: string) => `${UPDATER_NODE.name}|local|${root}|web-e2e`;

/**
 * Lays down one recorded Node with a version, no pause and no policy file, as
 * a fresh updater would leave it after one update. `available` is the
 * release its last run found on the canary channel, as the updater records
 * it; without it, the updater has not checked yet.
 */
export const seedUpdater = async (
  root: string,
  { available }: { readonly available?: string } = {},
) => {
  await mkdir(stateDirectory(root), { mode: 0o700, recursive: true });
  await rm(pauseFileOf(root), { force: true });
  await rm(policyFileOf(root), { force: true });
  await writeFile(
    join(stateDirectory(root), "update-state.json"),
    `${JSON.stringify({
      ...(available === undefined
        ? {}
        : {
            available: {
              channel: "canary",
              checkedAt: Date.parse(CHECKED_AT),
              version: available,
            },
          }),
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

const options = (name: string) => ({
  messageId: `request_web_${name}_${randomUUID().replaceAll("-", "")}`,
});

/** The version the test Node runs, as its own `node.update.check` gives it. */
export const runningVersion = async (client: LocalNodeClient) => {
  const { current } = await client.checkNodeUpdate(options("check"));
  return current;
};

/**
 * Sets the policy as another client would, through the Node: the change a
 * page that read the policy before has not seen.
 */
export const setPolicyElsewhere = async (
  client: LocalNodeClient,
  value: "automatic" | "manual" | "notify",
) => {
  const { revision } = await client.getNodeUpdatePolicy(options("policy"));
  await client.setNodeUpdatePolicy(
    {
      commandId: `command_web_policy_${randomUUID().replaceAll("-", "")}`,
      revision,
      value,
    },
    options("policy_set"),
  );
};
