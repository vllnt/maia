import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";

/** This CLI's version in these tests. */
export const CLI_VERSION = "1.2.3-canary.4";

/** The answer `maia-node service start --json` of `version` gives when the profile has no service. */
export const noService = (version: string) =>
  `printf '%s\\n' '{"ok":true,"result":{"command":"service.start","installed":false,"started":false,"version":"${version}"}}'`;
export const NO_SERVICE = noService(CLI_VERSION);

/** The script of the stub `maia-node` that `withStub` puts first on the `PATH`. */
const stubScript = (node: string, service: string) =>
  [
    "#!/bin/sh",
    'here="$(dirname "$0")"',
    'echo "$*" >> "$here/calls"',
    'if [ "$1" = service ]; then',
    service,
    "exit $?",
    "fi",
    'if [ "$1" = --version ]; then',
    `echo ${CLI_VERSION}`,
    "exit 0",
    "fi",
    node,
    "",
  ].join("\n");

/**
 * Runs `body` with a `maia-node` stub first on the `PATH`. The stub records
 * each call's arguments in `calls`, answers `service start` with `service`,
 * `--version` with the version this CLI never asks for, and runs `node` for
 * any other call.
 */
export const withStub = async (
  {
    node,
    service = NO_SERVICE,
  }: {
    readonly node: string;
    readonly service?: string;
  },
  body: (folder: string) => Promise<void>,
) => {
  const folder = await mkdtemp(join(tmpdir(), "maia-cli-launch-"));
  const path = process.env.PATH;
  const script = stubScript(node, service);
  try {
    await writeFile(join(folder, "maia-node"), script);
    await chmod(join(folder, "maia-node"), 0o755);
    process.env.PATH = `${folder}${delimiter}${path ?? ""}`;
    await body(folder);
  } finally {
    process.env.PATH = path;
    await rm(folder, { force: true, recursive: true });
  }
};

export const callsIn = (folder: string) =>
  readFile(join(folder, "calls"), "utf8").then((text) =>
    text.trim().split("\n"),
  );

export const POSIX = { skip: process.platform === "win32" };
