import { mkdtemp, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll } from "vitest";

import { sessionTemporaryRoot } from "../../../runtime/session-temporary/index.js";

import {
  DRIVER_SOURCE,
  GATEWAY_DRIVER_SOURCE,
  SANDBOX_DRIVER_SOURCE,
  UNRECOGNISED_DRIVER_SOURCE,
} from "./driver-sources.js";

/**
 * The folders and stand-in drivers a Claude Session test file runs against.
 * They exist once `useSessionFixture` has registered its hooks and the file's
 * tests start; importers read them as live bindings.
 */
export let directory = "";

export let driverPath = "";

export let gatewayDriverPath = "";

export let sandboxDriverPath = "";

export let unrecognisedDriverPath = "";

/** A stand-in driver in the fixture folder, readable by its owner alone. */
const writeDriver = async (name: string, source: string): Promise<string> => {
  const path = join(directory, name);
  await writeFile(path, source, { encoding: "utf8", mode: 0o600 });
  return path;
};

const createFolders = async (): Promise<void> => {
  directory = await realpath(await mkdtemp(join(tmpdir(), "maia-claude-")));
};

/**
 * Removes a test folder and, for each Session root in it, the short per-user
 * temporary root a launch moved outside it because the path was too long for
 * sandbox sockets, as under a long `TMPDIR`.
 * @param folder The test folder whose children are Session roots.
 */
export const removeTestFolder = async (folder: string): Promise<void> => {
  const roots = await readdir(folder).catch((): string[] => []);
  await Promise.all(
    roots
      .map((root) => sessionTemporaryRoot(join(folder, root, "0".repeat(16))))
      .filter((temporary) => !temporary.startsWith(`${folder}/`))
      .map((temporary) => rm(temporary, { force: true, recursive: true })),
  );
  await rm(folder, { force: true, recursive: true });
};

/** Creates the fixture folders and drivers before the file's tests and removes them after. */
export const useSessionFixture = (): void => {
  beforeAll(async () => {
    await createFolders();
    driverPath = await writeDriver("claude-driver.mjs", DRIVER_SOURCE);
    gatewayDriverPath = await writeDriver(
      "claude-gateway-driver.mjs",
      GATEWAY_DRIVER_SOURCE,
    );
    sandboxDriverPath = await writeDriver(
      "claude-sandbox-driver.mjs",
      SANDBOX_DRIVER_SOURCE,
    );
    unrecognisedDriverPath = await writeDriver(
      "claude-unrecognised-driver.mjs",
      UNRECOGNISED_DRIVER_SOURCE,
    );
  });

  afterAll(async () => {
    await removeTestFolder(directory);
  });
};
