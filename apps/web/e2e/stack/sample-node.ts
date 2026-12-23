/**
 * TEST INFRASTRUCTURE, for development. Starts the e2e test Node under a fresh
 * root with the stand-in Codex driver, authorized for both sample Projects,
 * and the e2e seed, so `pnpm dev`
 * has a Node with Projects and Sessions to show, and prints how to open it.
 *
 *   pnpm --filter @maiaos/web dev:sample-node [--public https://<host>[:<port>]]
 *
 * The Node admits the page of one origin: the dev front's own HTTPS origin by
 * default, or the `--public` origin of a TLS proxy in front of it. Send
 * SIGUSR2 for a new sign-in link (a code works once); Ctrl+C stops the Node
 * and removes its root. Build the Node and the CLI first:
 * `pnpm --filter "@maiaos/node..." --filter "@maiaos/cli..." build`.
 */
import process from "node:process";

import { webPorts } from "../../scripts/front/ports.ts";
import { CODEX_DRIVER_SOURCE } from "../codex/codex-driver.ts";
import { seedNode } from "../seed/seed.ts";

import { pairingLink, startNode } from "./node.ts";

const publicOrigin = (): string => {
  const index = process.argv.indexOf("--public");
  if (index === -1)
    return `https://127.0.0.1:${String(webPorts().development.front)}`;
  const url = new URL(process.argv[index + 1] ?? "");
  if (url.protocol !== "https:")
    throw new Error(
      "--public takes an https origin such as https://host:4177.",
    );
  return url.origin;
};

const origin = publicOrigin();
const node = await startNode(origin, { codexDriver: CODEX_DRIVER_SOURCE });
// The seed authorizes the stand-in Codex, so a New Session runs at once, as in the e2e stack.
await seedNode(node, { codex: true });

/** The web app signs in at its own root with the code in the fragment. */
const printSignIn = async (): Promise<void> => {
  const { hash } = new URL(await pairingLink(node, origin));
  console.info(`Sign in: ${origin}/${hash}`);
};

console.info(`Sample Node: ${node.origin} (root ${node.root})`);
console.info(`Run the app: pnpm --filter @maiaos/web dev ${node.origin}`);
await printSignIn();
console.info("SIGUSR2 prints a new sign-in link; Ctrl+C stops the Node.");

process.on("SIGUSR2", () => {
  printSignIn().catch((error: unknown) => {
    console.error(error);
  });
});

/**
 * Stops the Node and removes its root, then re-raises the signal with the
 * default handler so the process ends the way the signal asked.
 */
const stopOn = (signal: "SIGINT" | "SIGTERM"): void => {
  process.once(signal, () => {
    node
      .stop()
      .catch((error: unknown) => {
        console.error(error);
      })
      .finally(() => {
        process.kill(process.pid, signal);
      });
  });
};
stopOn("SIGINT");
stopOn("SIGTERM");
