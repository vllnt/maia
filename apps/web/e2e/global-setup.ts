/**
 * TEST INFRASTRUCTURE. Playwright's global setup: one seeded stack for the
 * whole run (`stack.ts`), so the seed runs once, not once per spec file and
 * viewport. The function it returns stops the stack after the last test.
 */
import { startSharedStack } from "./stack.ts";

const globalSetup = async () => startSharedStack();

export default globalSetup;
