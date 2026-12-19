import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";

import {
  launchArguments,
  nodeInstallCommand,
  serviceStartArguments,
  startLocalNode,
} from "./launch.js";

void test("launches the start form with the file its error goes to, and asks for the service of the profile", () => {
  assert.deepEqual(launchArguments("/tmp/x/error.json"), [
    "--desktop",
    "--error-file",
    "/tmp/x/error.json",
  ]);
  assert.deepEqual(launchArguments("/tmp/x/error.json", "work"), [
    "--desktop",
    "--profile",
    "work",
    "--error-file",
    "/tmp/x/error.json",
  ]);
  assert.deepEqual(serviceStartArguments("work"), [
    "service",
    "start",
    "--profile",
    "work",
    "--json",
  ]);
});

/** This CLI's version in these tests. */
const CLI_VERSION = "1.2.3-canary.4";

/** The answer `maia-node service start --json` of `version` gives when the profile has no service. */
const noService = (version: string) =>
  `printf '%s\\n' '{"ok":true,"result":{"command":"service.start","installed":false,"started":false,"version":"${version}"}}'`;
const NO_SERVICE = noService(CLI_VERSION);

/** A start that writes `line` to the file its `--error-file` names, then exits with `code`. */
const failsWith = (line: string, code: number) =>
  [
    'while [ "$#" -gt 0 ]; do',
    '  if [ "$1" = --error-file ]; then file="$2"; fi',
    "  shift",
    "done",
    `printf '%s\\n' '${line}' > "$file"`,
    'echo "$file" > "$here/error-file"',
    `exit ${String(code)}`,
  ].join("\n");

/**
 * Runs `body` with a `maia-node` stub first on the `PATH`. The stub records
 * each call's arguments in `calls`, answers `service start` with `service`,
 * `--version` with the version this CLI never asks for, and runs `node` for
 * any other call.
 */
const withStub = async (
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
  const script = [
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

const callsIn = (folder: string) =>
  readFile(join(folder, "calls"), "utf8").then((text) =>
    text.trim().split("\n"),
  );

const pidIn = (file: string) =>
  Effect.runPromise(
    Effect.tryPromise(() => readFile(file, "utf8")).pipe(
      Effect.map(Number),
      Effect.filterOrFail((pid) => Number.isInteger(pid) && pid > 0),
      Effect.retry({ schedule: Schedule.spaced("50 millis"), times: 100 }),
    ),
  );

const isAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

const POSIX = { skip: process.platform === "win32" };

void test(
  "a launch reports the exit code of a maia-node that ends before it is ready",
  POSIX,
  () =>
    withStub({ node: "exit 75" }, async () => {
      const node = await Effect.runPromise(
        Effect.scoped(startLocalNode(undefined, CLI_VERSION)),
      );
      assert.equal(node.via, "process");
      const exit = await Effect.runPromise(
        Effect.scoped(
          Effect.flatMap(
            startLocalNode(undefined, CLI_VERSION),
            (started) => started.exited,
          ),
        ),
      );
      assert.deepEqual(exit, { code: 75 });
    }),
);

/** The `MAIA_PROFILE` the service probe of `maia --profile b node start` sees under `ambient`. */
const probedProfile = (ambient?: string) =>
  withStub(
    {
      node: "exit 75",
      service: `echo "\${MAIA_PROFILE-unset}" > "$here/service-profile"\n${NO_SERVICE}`,
    },
    async (folder) => {
      const variable = process.env.MAIA_PROFILE;
      if (ambient === undefined) delete process.env.MAIA_PROFILE;
      else process.env.MAIA_PROFILE = ambient;
      try {
        await Effect.runPromise(
          Effect.scoped(startLocalNode("b", CLI_VERSION)),
        );
      } finally {
        if (variable === undefined) delete process.env.MAIA_PROFILE;
        else process.env.MAIA_PROFILE = variable;
      }
      const seen = await readFile(join(folder, "service-profile"), "utf8");
      assert.equal(seen.trim(), "b", `MAIA_PROFILE ${String(ambient)}`);
    },
  );

void test(
  "the service probe runs under the CLI's profile, whatever MAIA_PROFILE says",
  POSIX,
  async () => {
    await probedProfile();
    await probedProfile("elsewhere");
  },
);

/** The `--json` error line `maia-node` writes when its worker package is group-writable. */
const WRITABLE_PACKAGE = {
  code: "path_invalid",
  message:
    "The managed Pi worker package is writable by group or others. Remove that access, then start the Node again.",
  retryable: false,
};

void test(
  "a launch reads the error a maia-node that ends before it is ready wrote, runs no --version, and removes the error file's folder",
  POSIX,
  () =>
    withStub(
      {
        node: failsWith(
          JSON.stringify({ error: WRITABLE_PACKAGE, ok: false }),
          70,
        ),
      },
      async (folder) => {
        const exit = await Effect.runPromise(
          Effect.scoped(
            Effect.flatMap(
              startLocalNode("work", CLI_VERSION),
              (started) => started.exited,
            ),
          ),
        );
        assert.deepEqual(exit, { code: 70, error: WRITABLE_PACKAGE });
        const written = await readFile(join(folder, "error-file"), "utf8");
        const errorFile = written.trim();
        assert.deepEqual(await callsIn(folder), [
          "service start --profile work --json",
          `--desktop --profile work --error-file ${errorFile}`,
        ]);
        await assert.rejects(stat(dirname(errorFile)), { code: "ENOENT" });
      },
    ),
);

void test(
  "a launch reports no error when the error file holds no protocol error",
  POSIX,
  () =>
    withStub({ node: failsWith("not json", 70) }, async () => {
      const exit = await Effect.runPromise(
        Effect.scoped(
          Effect.flatMap(
            startLocalNode(undefined, CLI_VERSION),
            (started) => started.exited,
          ),
        ),
      );
      assert.deepEqual(exit, { code: 70 });
    }),
);

void test(
  "a launch reports no error when the maia-node that ended wrote no error file",
  POSIX,
  () =>
    withStub({ node: "exit 70" }, async () => {
      const exit = await Effect.runPromise(
        Effect.scoped(
          Effect.flatMap(
            startLocalNode(undefined, CLI_VERSION),
            (started) => started.exited,
          ),
        ),
      );
      assert.deepEqual(exit, { code: 70 });
    }),
);

/** The error `maia-node` writes for a failure whose message it cut to the protocol's 1024 characters. */
const CUT_TO_LIMIT = {
  code: "path_invalid",
  message: `The local runtime directory could not be prepared: ${"x".repeat(970)}...`,
  retryable: false,
};

void test(
  "a launch reads an error whose message maia-node cut to the protocol's limit",
  POSIX,
  () =>
    withStub(
      {
        node: failsWith(JSON.stringify({ error: CUT_TO_LIMIT, ok: false }), 70),
      },
      async () => {
        assert.equal(CUT_TO_LIMIT.message.length, 1024);
        const exit = await Effect.runPromise(
          Effect.scoped(
            Effect.flatMap(
              startLocalNode(undefined, CLI_VERSION),
              (started) => started.exited,
            ),
          ),
        );
        assert.deepEqual(exit, { code: 70, error: CUT_TO_LIMIT });
      },
    ),
);

void test(
  "a maia-node that refuses its settings before it answers as JSON fails the start with its own sentence",
  POSIX,
  () =>
    withStub(
      {
        node: 'echo spawned > "$here/spawned"',
        service: `echo 'network.ca_file in config.toml holds no valid PEM certificate.' >&2; exit 70`,
      },
      async (folder) => {
        const failure = await Effect.runPromise(
          Effect.flip(Effect.scoped(startLocalNode(undefined, CLI_VERSION))),
        );
        assert.equal(
          failure.message,
          "The Node did not start: network.ca_file in config.toml holds no valid PEM certificate.",
        );
        assert.deepEqual(await callsIn(folder), ["service start --json"]);
      },
    ),
);

void test(
  "a maia-node that refuses with no text still names the command to run",
  POSIX,
  () =>
    withStub({ node: "exit 0", service: "exit 70" }, async () => {
      const failure = await Effect.runPromise(
        Effect.flip(Effect.scoped(startLocalNode(undefined, CLI_VERSION))),
      );
      assert.match(
        failure.message,
        /run 'maia-node service start' to see why/u,
      );
    }),
);

void test(
  "a launched maia-node outlives the scope that launched it",
  POSIX,
  () =>
    withStub(
      { node: 'echo $$ > "$here/pid"\nexec sleep 30' },
      async (folder) => {
        await Effect.runPromise(
          Effect.scoped(startLocalNode(undefined, CLI_VERSION)),
        );
        const pid = await pidIn(join(folder, "pid"));
        try {
          assert.equal(isAlive(pid), true);
        } finally {
          process.kill(pid, "SIGKILL");
        }
      },
    ),
);

void test(
  "an installed background service starts through its service manager, and no maia-node is spawned beside it",
  POSIX,
  () =>
    withStub(
      {
        node: 'echo spawned > "$here/spawned"',
        service: `printf '%s\\n' '{"ok":true,"result":{"command":"service.start","installed":true,"manager":"launchd","started":true}}'`,
      },
      async (folder) => {
        const node = await Effect.runPromise(
          Effect.scoped(startLocalNode("work", CLI_VERSION)),
        );
        assert.equal(node.via, "service");
        assert.deepEqual(await callsIn(folder), [
          "service start --profile work --json",
        ]);
      },
    ),
);

void test(
  "a service manager that refuses fails the start with the Node's sentence, which names the command to run",
  POSIX,
  () =>
    withStub(
      {
        node: 'echo spawned > "$here/spawned"',
        service: `printf '%s\\n' '{"error":{"code":"service_failed","message":"The service manager did not start maia-node-default.service. Start it by hand: systemctl --user start '"'"'maia-node-default.service'"'"'"},"ok":false}' >&2; exit 70`,
      },
      async (folder) => {
        const failure = await Effect.runPromise(
          Effect.flip(Effect.scoped(startLocalNode(undefined, CLI_VERSION))),
        );
        assert.match(
          failure.message,
          /Start it by hand: systemctl --user start 'maia-node-default\.service'/u,
        );
        assert.deepEqual(await callsIn(folder), ["service start --json"]);
      },
    ),
);

void test(
  "an unreadable answer about the service starts nothing beside it",
  POSIX,
  () =>
    withStub({ node: "exit 0", service: "echo started" }, async (folder) => {
      const failure = await Effect.runPromise(
        Effect.flip(Effect.scoped(startLocalNode(undefined, CLI_VERSION))),
      );
      assert.match(failure.message, /was unreadable/u);
      assert.deepEqual(await callsIn(folder), ["service start --json"]);
    }),
);

void test(
  "a maia-node too old to report its service starts nothing beside it",
  POSIX,
  () =>
    withStub({ node: "exit 0", service: "exit 64" }, async (folder) => {
      const failure = await Effect.runPromise(
        Effect.flip(Effect.scoped(startLocalNode(undefined, CLI_VERSION))),
      );
      assert.match(failure.message, /predates 'maia-node service start'/u);
      assert.deepEqual(await callsIn(folder), ["service start --json"]);
    }),
);

void test(
  "a maia-node of another version than this CLI is refused before it starts, and the message names the matching install",
  POSIX,
  () =>
    withStub(
      {
        node: 'echo spawned > "$here/spawned"',
        service: noService("1.2.3-nightly.1"),
      },
      async (folder) => {
        const failure = await Effect.runPromise(
          Effect.flip(Effect.scoped(startLocalNode(undefined, CLI_VERSION))),
        );
        assert.match(
          failure.message,
          /is version 1\.2\.3-nightly\.1, not 1\.2\.3-canary\.4 like this maia/u,
        );
        assert.ok(
          failure.message.includes(
            "\n  pnpm add -g --ignore-scripts --config.package-import-method=clone-or-copy --config.minimum-release-age-exclude='@maiaos/*' @maiaos/node@1.2.3-canary.4\n",
          ),
          failure.message,
        );
        assert.deepEqual(await callsIn(folder), ["service start --json"]);
      },
    ),
);

/** A page of the repository, read as the documentation shows it. */
const repositoryFile = (path: string) =>
  readFile(new URL(`../../../../../${path}`, import.meta.url), "utf8");

void test("the install line the refusal names is the documented one", async () => {
  const documented = nodeInstallCommand("canary");
  const install = await repositoryFile("docs/getting-started/install.mdx");
  const readme = await repositoryFile("services/node/README.md");
  assert.ok(
    readme.split("\n").includes(documented),
    "the Node's README shows the line with canary",
  );
  assert.ok(
    install.split("\n").some((line) => line.startsWith(documented)),
    "the install page shows the line with canary",
  );
  assert.ok(
    install.includes(`\`${nodeInstallCommand("<version>")}\``),
    "the install page names the line the refusal prints, with <version>",
  );
});

void test(
  "a maia-node too old to report its version from service start is refused before it starts",
  POSIX,
  () =>
    withStub(
      {
        node: 'echo spawned > "$here/spawned"',
        service: `printf '%s\\n' '{"ok":true,"result":{"command":"service.start","installed":false,"started":false}}'`,
      },
      async (folder) => {
        const failure = await Effect.runPromise(
          Effect.flip(Effect.scoped(startLocalNode(undefined, CLI_VERSION))),
        );
        assert.match(
          failure.message,
          /is of an unknown version, not 1\.2\.3-canary\.4/u,
        );
        assert.deepEqual(await callsIn(folder), ["service start --json"]);
      },
    ),
);

const CLI_BIN_PATH = fileURLToPath(
  new URL("../../../dist/bin/maia.mjs", import.meta.url),
);
const CLI_PACKAGE = new URL("../../../package.json", import.meta.url);
/** The exit code of a command a signal interrupted, as a shell reports it. */
const EXIT_INTERRUPTED = 130;

void test(
  "Ctrl-C while maia node start waits for the Node removes the private folder of its error file and exits 130",
  POSIX,
  async () => {
    const version: unknown = Reflect.get(
      new Object(JSON.parse(await readFile(CLI_PACKAGE, "utf8"))),
      "version",
    );
    assert.equal(typeof version, "string");
    const node = [
      'while [ "$#" -gt 0 ]; do',
      '  if [ "$1" = --error-file ]; then file="$2"; fi',
      "  shift",
      "done",
      'echo "$$" > "$here/pid"',
      'echo "$file" > "$here/error-file"',
      "exec sleep 60",
    ].join("\n");
    await withStub(
      { node, service: noService(String(version)) },
      async (folder) => {
        const profile = join(folder, "profile");
        const temporary = join(profile, "tmp");
        await mkdir(temporary, { recursive: true });
        const command = spawn(
          process.execPath,
          [CLI_BIN_PATH, "node", "start"],
          {
            env: {
              ...process.env,
              ["HOME"]: profile,
              ["MAIA_HOME"]: join(profile, "maia"),
              ["TMPDIR"]: temporary,
              ["XDG_RUNTIME_DIR"]: join(profile, "runtime"),
              ["XDG_STATE_HOME"]: join(profile, "state"),
            },
            stdio: "ignore",
          },
        );
        const exited = once(command, "exit");
        const pid = await pidIn(join(folder, "pid"));
        try {
          const written = await readFile(join(folder, "error-file"), "utf8");
          const errorFile = written.trim();
          await stat(dirname(errorFile));
          command.kill("SIGINT");
          await exited;
          await assert.rejects(stat(dirname(errorFile)), { code: "ENOENT" });
          assert.equal(command.exitCode, EXIT_INTERRUPTED);
        } finally {
          command.kill("SIGKILL");
          if (isAlive(pid)) process.kill(pid, "SIGKILL");
        }
      },
    );
  },
);
