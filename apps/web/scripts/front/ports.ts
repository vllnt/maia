import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { checkoutPorts } from "../../../../scripts/dev/isolation.mjs";

const repositoryRoot = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../../..",
);

/** The loopback ports of one run: the Next server and the HTTPS front before it. */
export type WebPorts = {
  readonly front: number;
  readonly next: number;
};

/**
 * The web app's ports from the checkout's port block (scripts/dev/worktree/ports.mjs),
 * so parallel worktrees never share one: a pair for `dev`, and the Next
 * server of the end-to-end run, whose front takes a free port (e2e/stack/stack.ts).
 */
export const webPorts = (): {
  readonly development: WebPorts;
  readonly e2e: Pick<WebPorts, "next">;
} => {
  const block = checkoutPorts(repositoryRoot);
  return {
    development: {
      front: block.webDevelopmentFront,
      next: block.webDevelopment,
    },
    e2e: { next: block.webE2e },
  };
};
