import type { Page } from "@playwright/test";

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

/**
 * Relays the page's operations to the test Node, and returns the console
 * errors and uncaught exceptions the page raises, for a test to check.
 */
export const watchPage = async (page: Page, harness: Harness) => {
  const errors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  page.on("pageerror", (error) => {
    errors.push(error.message);
  });
  await relayToNode(page, harness.node.transport);
  return errors;
};
