import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import * as Effect from "effect/Effect";

import { startLocalNode } from "../index.js";
import {
  callsIn,
  CLI_VERSION,
  noService,
  POSIX,
  withStub,
} from "../testing/launch.js";

import { nodeInstallCommand } from "./node-executable.js";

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
            "\n  pnpm add -g --ignore-scripts --config.package-import-method=copy --config.minimum-release-age-exclude='@maiaos/*' @maiaos/node@1.2.3-canary.4\n",
          ),
          failure.message,
        );
        assert.deepEqual(await callsIn(folder), ["service start --json"]);
      },
    ),
);

/** A page of the repository, read as the documentation shows it. */
const repositoryFile = (path: string) =>
  readFile(new URL(`../../../../../../${path}`, import.meta.url), "utf8");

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
