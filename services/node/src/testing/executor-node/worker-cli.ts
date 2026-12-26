import { fileURLToPath } from "node:url";

import type { WorkerCli } from "../../harness/worker-mcp/index.js";

/**
 * The CLI bundle this checkout built. A Node test runs from source, where no
 * `maia.mjs` sits beside the module the way the Node's build places it, so
 * it hands the worker MCP launch this bundle on the test's own runtime.
 *
 * @returns The test runtime and the workspace CLI bundle.
 */
export const workspaceWorkerCli = (): WorkerCli => ({
  entries: [
    fileURLToPath(
      new URL("../../../../../apps/cli/dist/bin/maia.mjs", import.meta.url),
    ),
  ],
  node: process.execPath,
});
