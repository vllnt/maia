import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";

import { Effect, Option, type Scope } from "effect";

import type { BrowserMemory, BrowserNetwork } from "../browser/index.js";

/** The public name the test network maps to loopback, so a `public` browser reaches the fixture. */
export const PUBLIC_TEST_HOST = "site.test";

/**
 * A test network: `site.test` resolves to a documentation address the policy
 * treats as public, and the gate dials loopback for it; every other name
 * resolves as the system does.
 */
export const testBrowserNetwork: BrowserNetwork = {
  dial: (address) => (address === "203.0.113.10" ? "127.0.0.1" : address),
  lookup: (host) =>
    Effect.succeed(
      host === PUBLIC_TEST_HOST ? ["203.0.113.10"] : ["127.0.0.1"],
    ),
};

/** A browser that always measures small. */
export const smallBrowserMemory: BrowserMemory = () =>
  Effect.succeed(Option.some(1024));

const PAGES: Readonly<Record<string, string>> = {
  "/": `<!doctype html><html><head><title>Fixture</title></head><body>
<h1>Browser fixture</h1>
<button onclick="document.title='Clicked'">Go</button>
<form onsubmit="event.preventDefault();document.title='Sent '+document.getElementById('name').value">
<label for="name">Name</label><input id="name">
</form>
<label for="color">Color</label><select id="color" onchange="document.title='Color '+this.value">
<option value="red">Red</option><option value="blue">Blue</option></select>
</body></html>`,
};

/**
 * `/redirect/loopback` sends a browser to this fixture's own page on
 * loopback, the one target a redirect test needs; no request names where a
 * redirect goes.
 */
const answer = (request: IncomingMessage, response: ServerResponse) => {
  const url = new URL(request.url ?? "/", "http://fixture");
  if (url.pathname === "/redirect/loopback") {
    const port = String(request.socket.localPort);
    response.writeHead(302, { location: `http://127.0.0.1:${port}/` }).end();
    return;
  }
  const page = PAGES[url.pathname];
  if (page === undefined) {
    response.writeHead(404).end();
    return;
  }
  response.writeHead(200, { "content-type": "text/html" }).end(page);
};

/** A static site on an ephemeral loopback port for the life of the scope. */
export const serveBrowserFixture: Effect.Effect<number, never, Scope.Scope> =
  Effect.acquireRelease(
    Effect.callback<{ readonly close: () => void; readonly port: number }>(
      (resume) => {
        const server = createServer(answer);
        server.listen(0, "127.0.0.1", () => {
          const address = server.address();
          resume(
            Effect.succeed({
              close: () => {
                server.closeAllConnections();
                server.close();
              },
              port:
                typeof address === "object" && address !== null
                  ? address.port
                  : 0,
            }),
          );
        });
      },
    ),
    ({ close }) => Effect.sync(close),
  ).pipe(Effect.map(({ port }) => port));

/**
 * Whether this machine can launch the headless Chromium the Node's
 * playwright-core runs. CI installs it and sets
 * `MAIA_BROWSER_TESTS=required`, so there a missing browser fails the run
 * instead of skipping the browser tests.
 */
export const browserInstalled = async (): Promise<boolean> => {
  const installed = await import("playwright-core")
    .then(({ chromium }) => chromium.launch({ headless: true }))
    .then(
      (browser) => browser.close().then(() => true),
      () => false,
    );
  if (!installed && process.env.MAIA_BROWSER_TESTS === "required")
    throw new Error(
      "MAIA_BROWSER_TESTS=required, but playwright-core's Chromium is not installed.",
    );
  return installed;
};
