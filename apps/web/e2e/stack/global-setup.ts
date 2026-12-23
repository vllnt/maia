/**
 * TEST INFRASTRUCTURE. Playwright's global setup: the production Next server
 * (`next-server.ts`, `pnpm build` first), then one seeded stack for the whole
 * run (`stack.ts`), so the seed runs once, not once per spec file and
 * viewport. The function it returns stops both after the last test. A signal
 * that ends the run stops the Next server and the stack's Node before their
 * folders go (`ownProcess`), as Playwright's own web server would not.
 * The run's own record starts empty (`run-log.ts`).
 */
import { once } from "node:events";
import process from "node:process";

import { webPorts } from "../../scripts/front/ports.ts";
import { clearRunLog } from "../relay-tap/run-log.ts";

import { startNext } from "./next-server.ts";
import { startSharedStack } from "./stack.ts";

const globalSetup = async () => {
  clearRunLog();
  const asked = performance.now();
  const next = await startNext(webPorts().e2e.next);
  // Kept in the run's output, to compare with the web server Playwright started.
  process.stdout.write(
    `Next answered after ${String(Math.round(performance.now() - asked))} ms.\n`,
  );
  const stopNext = async () => {
    if (next.exitCode !== null || next.signalCode !== null) return;
    const exited = once(next, "exit");
    next.kill("SIGTERM");
    await exited;
  };
  try {
    const stopStack = await startSharedStack();
    return async () => {
      try {
        await stopStack();
      } finally {
        await stopNext();
      }
    };
  } catch (error: unknown) {
    await stopNext();
    throw error;
  }
};

export default globalSetup;
