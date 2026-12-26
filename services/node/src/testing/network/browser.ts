import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";

import { Config, Effect, Option, type Scope } from "effect";

import {
  type BrowserAutomation,
  type BrowserMemory,
  type BrowserNetwork,
  detectBrowserAutomation,
} from "../../browser/index.js";

/** The public name the test network maps to loopback, so a `public` browser reaches the fixture. */
export const PUBLIC_TEST_HOST = "site.test";

const PUBLIC_TEST_ADDRESS = "93.184.216.34";

/**
 * A test network: `site.test` resolves to a public address, and the gate
 * dials loopback for it, so no request leaves the machine; every other name
 * resolves to loopback.
 */
export const testBrowserNetwork: BrowserNetwork = {
  dial: (address) => (address === PUBLIC_TEST_ADDRESS ? "127.0.0.1" : address),
  lookup: (host) =>
    Effect.succeed(
      host === PUBLIC_TEST_HOST ? [PUBLIC_TEST_ADDRESS] : ["127.0.0.1"],
    ),
};

/** A browser that always measures small. */
export const smallBrowserMemory: BrowserMemory = () =>
  Effect.succeed(Option.some(1024));

const PAGES: Readonly<Record<string, string>> = {
  "/": `<!doctype html><html><head><title>Fixture</title></head><body>
<h1>Browser fixture</h1>
<p>Static paragraph text</p>
<button onclick="document.title='Clicked'">Go</button>
<form onsubmit="event.preventDefault();document.title='Sent '+document.getElementById('name').value">
<label for="name">Name</label><input id="name">
</form>
<label for="color">Color</label><select id="color" onchange="document.title='Color '+this.value">
<option value="red">Red</option><option value="blue">Blue</option>
<option value="--json">Flag</option></select>
</body></html>`,
  "/cookie": `<!doctype html><html><head><title>Cookie</title></head><body>
<script>document.title='Cookie '+(document.cookie||'none')</script></body></html>`,
  "/count": `<!doctype html><html><head><title>Count 0</title></head><body>
<script>let n=0</script><button onclick="n++;document.title='Count '+n">Add</button>
</body></html>`,
  "/link": `<!doctype html><html><head><title>Link</title></head><body>
<a href="/redirect/loopback">Away</a></body></html>`,
  "/spin": `<!doctype html><html><head><title>Spin</title></head><body>
<button onclick="for(;;){}">Spin</button></body></html>`,
};

/**
 * `/redirect/loopback` sends a browser to this fixture's own page on
 * loopback, the one target a redirect test needs; no request names where a
 * redirect goes. `/cookie/set` sets a cookie and shows it.
 */
const answer = (request: IncomingMessage, response: ServerResponse) => {
  const url = new URL(request.url ?? "/", "http://fixture");
  if (url.pathname === "/cookie/set") {
    response
      .writeHead(200, {
        "content-type": "text/html",
        "set-cookie": "maia=a; Path=/",
      })
      .end(PAGES["/cookie"]);
    return;
  }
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

export type BrowserFixture = {
  /** Requests that named the loopback address itself: what a public browser must never send. */
  readonly loopbackRequests: () => number;
  readonly port: number;
};

type Listening = { readonly close: () => void; readonly port: number };

/** Serves `handler` on an ephemeral loopback port. */
const listen = (handler: Parameters<typeof createServer>[1]) =>
  Effect.callback<Listening>((resume) => {
    const server = createServer(handler);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      resume(
        Effect.succeed({
          close: () => {
            server.closeAllConnections();
            server.close();
          },
          port:
            typeof address === "object" && address !== null ? address.port : 0,
        }),
      );
    });
  });

/** A static site on an ephemeral loopback port for the life of the scope. */
export const serveBrowserFixture: Effect.Effect<
  BrowserFixture,
  never,
  Scope.Scope
> = Effect.suspend(() => {
  let loopback = 0;
  return Effect.acquireRelease(
    listen((request, response) => {
      if (request.headers.host?.startsWith("127.0.0.1") === true) loopback += 1;
      answer(request, response);
    }),
    ({ close }) => Effect.sync(close),
  ).pipe(
    Effect.map(({ port }) => ({ loopbackRequests: () => loopback, port })),
  );
});

/**
 * The external automation CLI when this machine's PATH holds its pinned
 * release; its tests skip without it.
 */
export const testBrowserAutomation: Effect.Effect<
  Option.Option<BrowserAutomation>
> = Effect.flatMap(
  Effect.orElseSucceed(Config.String("PATH"), () => ""),
  detectBrowserAutomation,
);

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
