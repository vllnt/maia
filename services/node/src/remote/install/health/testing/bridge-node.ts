import { chmod, mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

import { Effect, Exit, Scope } from "effect";
import { afterAll, beforeAll } from "vitest";

import type { TemporaryDirectory } from "../../../../../../../scripts/lib/temporary-directory.mjs";
import {
  makeTestHome,
  platformLayer,
  removeTestHome,
  type TestHome,
} from "../../../testing/host.js";
import {
  BRIDGE_TEST_PROFILE,
  makeNodeRoot,
  nodeTestEnvironment,
  startBridgeTestNode,
} from "../../../testing/node.js";

const NODE_BIN = fileURLToPath(
  new URL("../../../../../dist/bin/maia-node.mjs", import.meta.url),
);

/** The test home of the file's readiness cases; set once `useBridgeNode` has run its hooks. */
export let home: TestHome;
/** The test-mode Node's root; set once `useBridgeNode` has run its hooks. */
export let nodeRoot: TemporaryDirectory;
let nodeScope: Scope.Closeable;

/** Starts a test home and a test-mode Node before the enclosing tests and removes both after. */
export const useBridgeNode = (): void => {
  beforeAll(async () => {
    home = await makeTestHome();
    nodeRoot = makeNodeRoot();
    nodeScope = await Effect.runPromise(Scope.make());
    await Effect.runPromise(
      startBridgeTestNode(nodeRoot.path).pipe(
        Scope.provide(nodeScope),
        Effect.provide(platformLayer),
      ),
    );
  }, 30_000);

  afterAll(async () => {
    await Effect.runPromise(Scope.close(nodeScope, Exit.void));
    nodeRoot.remove();
    await removeTestHome(home);
  });
};

/** The launcher an install writes, here pointing at the test-mode Node. */
export const writeLauncher = async (path: string, before = "") => {
  const environment = Object.entries(nodeTestEnvironment(nodeRoot.path))
    .map(([name, value]) => `export ${name}='${value}'`)
    .join("\n");
  await mkdir(dirname(path), { recursive: true });
  await writeFile(
    path,
    `#!/bin/sh\n${before}${environment}\nexec '${process.execPath}' '${NODE_BIN}' bridge --profile ${BRIDGE_TEST_PROFILE}\n`,
  );
  await chmod(path, 0o700);
};
