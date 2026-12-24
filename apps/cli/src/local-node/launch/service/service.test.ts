import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";

import * as Effect from "effect/Effect";

import { startLocalNode } from "../index.js";
import {
  callsIn,
  CLI_VERSION,
  NO_SERVICE,
  POSIX,
  withStub,
} from "../testing/launch.js";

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
        // The launched stub outlives this call: wait for its end, or it may
        // still write in the folder when `withStub` removes it.
        await Effect.runPromise(
          Effect.scoped(
            Effect.flatMap(
              startLocalNode("b", CLI_VERSION),
              (started) => started.exited,
            ),
          ),
        );
      } finally {
        if (variable === undefined) delete process.env.MAIA_PROFILE;
        else process.env.MAIA_PROFILE = variable;
      }
      const seen = await readFile(join(folder, "service-profile"), "utf8");
      assert.equal(seen.trim(), "b", `MAIA_PROFILE ${String(ambient)}`);
      const calls = await callsIn(folder);
      assert.deepEqual(
        calls.map((call) => call.replace(/ --error-file .*/u, "")),
        ["service start --profile b --json", "--desktop --profile b"],
        `the calls, MAIA_PROFILE ${String(ambient)}`,
      );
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
