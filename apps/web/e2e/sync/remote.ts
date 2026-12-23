/**
 * TEST INFRASTRUCTURE. SYNC-HIDDEN's remote case: a second test Node that
 * the first registers as a remote Node, as a person registers a Node on
 * another machine. A stand-in `ssh` runs the remote command on this
 * machine, where it starts the second Node's bridge. The first Node finds
 * the stand-in first on its `PATH`; the Desktop probe build takes it from
 * `MAIA_DESKTOP_SYNC_SSH`, which that build alone reads.
 */
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import { CODEX_DRIVER_SOURCE } from "../codex/codex-driver.ts";
import { seedBare } from "../seed/seed.ts";
import { runCli, startNode, type TestNode } from "../stack/node.ts";

/** The name the first Node registers the second as, and its key in the page's Node field. */
export const REMOTE_NAME = "node-b";
export const REMOTE_KEY = `remote:${REMOTE_NAME}`;

const NODE_BIN = fileURLToPath(
  new URL("../../../../services/node/dist/bin/maia-node.mjs", import.meta.url),
);
/** The profile every test Node runs on. */
const PROFILE = "web-e2e";

/** Drops ssh's options and the host, then runs the remote command here, as the host's shell would. */
const FAKE_SSH = `#!/bin/sh
while [ "$#" -gt 0 ] && [ "$1" != "--" ]; do shift; done
shift; shift
exec /bin/sh -c "$*"
`;

const quoted = (word: string) => `'${word.replaceAll("'", `'\\''`)}'`;

/** Starts the second Node's bridge in that Node's own environment alone. */
const launcherOf = (node: TestNode) =>
  [
    "#!/bin/sh",
    [
      "exec /usr/bin/env -i",
      ...Object.entries(node.environment).map(([name, value]) =>
        quoted(`${name}=${value ?? ""}`),
      ),
      quoted(process.execPath),
      quoted(NODE_BIN),
      `bridge --profile ${PROFILE}`,
    ].join(" "),
    "",
  ].join("\n");

/** The folder of the first Node's `PATH` that holds its `maia` stand-in: the stand-in `ssh` joins it. */
const binOf = (node: TestNode) => {
  const bin = (node.environment.PATH ?? "")
    .split(":")
    .find((folder) => folder.startsWith("/tmp/m-web-bin-"));
  if (bin === undefined) throw new Error("The test Node has no bin folder.");
  return bin;
};

const writeScript = async (path: string, body: string) =>
  writeFile(path, body, { mode: 0o700 });

/** Registers, on `local`, the Node `launcher` starts the bridge of, as a person does with the CLI. */
const register = async (local: TestNode, launcher: string) => {
  const registered = await runCli(local, [
    ...`--json node register node-b.example.com --remote-profile ${PROFILE}`.split(
      " ",
    ),
    "--name",
    REMOTE_NAME,
    "--yes",
    "--launcher",
    launcher,
  ]);
  if (registered.code !== 0)
    throw new Error(`maia node register: ${registered.stdout}`);
};

export type RemoteNode = {
  /** The second Node itself, which the CLI changes. */
  readonly node: TestNode;
  /** Its two seeded Projects, each with its Workspace Home. */
  readonly seeded: Awaited<ReturnType<typeof seedBare>>;
  /** The stand-in `ssh` the Desktop probe takes. */
  readonly ssh: string;
  /** Stops the second Node and removes the scripts. */
  readonly stop: () => Promise<void>;
};

/**
 * Starts a second seeded Node and registers it on `local` as
 * `REMOTE_NAME`, over the stand-in `ssh`.
 */
export const startRemote = async (local: TestNode): Promise<RemoteNode> => {
  const node = await startNode("https://127.0.0.1:9", {
    codexDriver: CODEX_DRIVER_SOURCE,
  });
  const folder = await mkdtemp("/tmp/maia-sync-remote-");
  const stop = async () => {
    await node.stop();
    await rm(folder, { force: true, recursive: true });
    await rm(join(binOf(local), "ssh"), { force: true });
  };
  try {
    const seeded = await seedBare(node, ["docs", "web"]);
    const ssh = join(folder, "ssh");
    const launcher = join(folder, "launcher");
    await writeScript(ssh, FAKE_SSH);
    await writeScript(join(binOf(local), "ssh"), FAKE_SSH);
    await writeScript(launcher, launcherOf(node));
    await register(local, launcher);
    return { node, seeded, ssh, stop };
  } catch (error: unknown) {
    await stop();
    throw error;
  }
};
