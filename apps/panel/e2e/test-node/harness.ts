import type { Page } from "@playwright/test";

import { PANEL_SESSION_STORAGE_KEY } from "../../src/platform/browser/index.js";

import { relayToNode } from "./relay.js";
import { seedNode } from "./seed.js";
import { serveBuild, type Site, type SiteOptions } from "./site.js";
import { startTestNode, type TestNode } from "./test-node.js";

/** What every test of a run shares: one seeded test Node and the served build. */
export type Harness = {
  readonly node: TestNode;
  /** The feature areas whose `seed-<area>.ts` ran after the base seed. */
  readonly seeded: readonly string[];
  readonly site: Site;
  readonly stop: () => Promise<void>;
};

/** Serves the panel's build and starts a seeded test Node. */
export const startHarness = async (
  options: SiteOptions = {},
): Promise<Harness> => {
  const site = await serveBuild(options);
  const node = await startTestNode().catch(async (error: unknown) => {
    await site.close();
    throw error;
  });
  const seeded = await seedNode(node.client, node.root).catch(
    async (error: unknown) => {
      await node.stop();
      await site.close();
      throw error;
    },
  );
  return {
    node,
    seeded,
    site,
    stop: async () => {
      await node.stop();
      await site.close();
    },
  };
};

/** Collects the console errors and uncaught exceptions the page raises, for a test to check. */
export const collectErrors = (page: Page) => {
  const errors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  page.on("pageerror", (error) => {
    errors.push(error.message);
  });
  return errors;
};

/** The value a relay page keeps as its session; the relay drops it and adds the test Node's credential. */
const RELAY_SESSION = "relay";

/**
 * Relays the page's operations to the test Node, and returns the console
 * errors and uncaught exceptions the page raises, for a test to check. The
 * page starts with a stored session value, so the panel renders its screens
 * without a sign-in.
 */
export const watchPage = async (page: Page, harness: Harness) => {
  const errors = collectErrors(page);
  await page.addInitScript(
    ([key, value]) => {
      sessionStorage.setItem(key, value);
    },
    [PANEL_SESSION_STORAGE_KEY, RELAY_SESSION] as const,
  );
  await relayToNode(page, harness.node.transport);
  return errors;
};
