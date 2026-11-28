/**
 * TEST INFRASTRUCTURE. Playwright's global setup: one seeded stack for the
 * whole run (`stack.ts`), so the seed runs once, not once per spec file and
 * viewport. The function it returns stops the stack after the last test.
 * The run's own record starts empty (`run-log.ts`).
 */
import { clearRunLog } from "./run-log.ts";
import { startSharedStack } from "./stack.ts";

const globalSetup = async () => {
  clearRunLog();
  return startSharedStack();
};

export default globalSetup;
