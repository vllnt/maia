/**
 * TEST INFRASTRUCTURE. The export smoke's global setup: the static host
 * over `out/` (`pnpm build:export` first), then the seeded stack, whose
 * front sends `/panel/` to the test Node and every other path to the static
 * host, so the page and the Node share one origin as they do today.
 */
import { fileURLToPath } from "node:url";

import { startSharedStack } from "../stack/stack.ts";

import { startStaticHost } from "./static-host.ts";

const OUT = fileURLToPath(new URL("../../out", import.meta.url));

const globalSetup = async () => {
  const host = await startStaticHost(OUT);
  const stop = await startSharedStack(host.port);
  return async () => {
    await stop();
    await host.close();
  };
};

export default globalSetup;
