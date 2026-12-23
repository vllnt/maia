import { Script } from "node:vm";

import { expect, it } from "vitest";

import { ADMIN_MONITOR_ASSETS } from "./assets.js";

class FakeElement {
  readonly attributes = new Map<string, string>();
  children: FakeElement[] = [];
  className = "";
  disabled = false;
  hidden = false;
  readonly listeners = new Map<string, () => Promise<void> | void>();
  textContent = "";

  addEventListener(name: string, listener: () => Promise<void> | void): void {
    this.listeners.set(name, listener);
  }

  append(...children: FakeElement[]): void {
    this.children.push(...children);
  }

  replaceChildren(...children: FakeElement[]): void {
    this.children = children;
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
  }
}

const elementIds = [
  "activity-list",
  "connection",
  "connection-dot",
  "error",
  "graph",
  "graph-count",
  "graph-edges",
  "graph-empty",
  "graph-nodes",
  "logout",
  "observed-at",
  "projects-count",
  "projects-list",
  "raw-snapshot",
  "runtimes-count",
  "runtimes-list",
  "sessions-count",
  "sessions-list",
  "summary-cards",
] as const;

const makeDocument = (): {
  readonly elements: Map<string, FakeElement>;
  readonly value: {
    createElement: () => FakeElement;
    createElementNS: () => FakeElement;
    getElementById: (id: string) => FakeElement;
  };
} => {
  const elements = new Map<string, FakeElement>(
    elementIds.map((id) => [id, new FakeElement()] as const),
  );
  return {
    elements,
    value: {
      createElement: () => new FakeElement(),
      createElementNS: () => new FakeElement(),
      getElementById: (id) => {
        const found = elements.get(id);
        if (found === undefined) throw new Error(`Unknown element ${id}.`);
        return found;
      },
    },
  };
};

const waitUntil = (condition: () => boolean, attempts = 20): Promise<void> => {
  if (condition()) return Promise.resolve();
  if (attempts <= 0) {
    return Promise.reject(new Error("Browser harness condition timed out."));
  }
  return new Promise((resolve) => setTimeout(resolve, 0)).then(() =>
    waitUntil(condition, attempts - 1),
  );
};

type PendingSnapshot = {
  readonly resolve: (response: Response) => void;
  readonly signal: AbortSignal;
};

const runBrowser = (): {
  readonly calls: { readonly headers: Headers; readonly path: string }[];
  readonly document: ReturnType<typeof makeDocument>;
  pending?: PendingSnapshot;
} => {
  const document = makeDocument();
  const state: {
    readonly calls: { readonly headers: Headers; readonly path: string }[];
    readonly document: ReturnType<typeof makeDocument>;
    pending?: PendingSnapshot;
  } = { calls: [], document };
  const fakeFetch = (input: Request | string | URL, init?: RequestInit) => {
    const path = String(input);
    const headers = new Headers(init?.headers);
    state.calls.push({ headers, path });
    if (path.endsWith("/api/v1/bootstrap")) {
      return Promise.resolve(
        Response.json({ token: "s".repeat(43) }, { status: 200 }),
      );
    }
    if (path.endsWith("/api/v1/logout")) {
      return Promise.resolve(new Response(undefined, { status: 204 }));
    }
    return new Promise<Response>((resolve) => {
      const requestSignal = init?.signal;
      if (requestSignal === undefined || requestSignal === null) {
        throw new Error("Missing request signal.");
      }
      state.pending = { resolve, signal: requestSignal };
    });
  };
  const script = ADMIN_MONITOR_ASSETS.get("/app.js")?.body;
  if (script === undefined) throw new Error("Missing browser script.");
  const browserContext: Record<string, unknown> = {
    clearTimeout,
    document: document.value,
    fetch: fakeFetch,
    history: { replaceState: () => true },
    location: { hash: `#bootstrap=${"b".repeat(43)}` },
    setTimeout,
  };
  Reflect.set(browserContext, "AbortController", AbortController);
  Reflect.set(browserContext, "DOMException", DOMException);
  Reflect.set(browserContext, "Headers", Headers);
  Reflect.set(browserContext, "Response", Response);
  Reflect.set(browserContext, "TextDecoder", TextDecoder);
  Reflect.set(browserContext, "URLSearchParams", URLSearchParams);
  new Script(script).runInNewContext(browserContext);
  return state;
};

const requireElement = (
  document: ReturnType<typeof makeDocument>,
  id: string,
): FakeElement => {
  const found = document.elements.get(id);
  if (found === undefined) throw new Error(`Missing element ${id}.`);
  return found;
};

const seedProtectedDom = (document: ReturnType<typeof makeDocument>): void => {
  requireElement(document, "raw-snapshot").textContent = "secret delayed data";
  requireElement(document, "projects-count").textContent = "7";
  requireElement(document, "sessions-count").textContent = "8";
  requireElement(document, "runtimes-count").textContent = "9";
  requireElement(document, "graph-nodes").children = [new FakeElement()];
  requireElement(document, "graph-edges").children = [new FakeElement()];
};

it("aborts a delayed snapshot and cannot repaint protected DOM after logout", async () => {
  const browser = runBrowser();
  await waitUntil(() => browser.pending !== undefined);
  seedProtectedDom(browser.document);
  const logout = requireElement(browser.document, "logout");
  await logout.listeners.get("click")?.();
  expect(browser.pending?.signal.aborted).toBe(true);
  expect(browser.calls.at(-1)?.headers.get("authorization")).toBe(
    `Bearer ${"s".repeat(43)}`,
  );
  browser.pending?.resolve(
    Response.json({ projection: { projects: [{ name: "secret" }] } }),
  );
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(browser.document.elements.get("raw-snapshot")?.textContent).toBe(
    "Signed out",
  );
  expect(browser.document.elements.get("projects-count")?.textContent).toBe(
    "0",
  );
  expect(browser.document.elements.get("graph-nodes")?.children).toHaveLength(
    0,
  );
  expect(browser.document.elements.get("connection")?.textContent).toBe(
    "Signed out",
  );
});

it("clears protected DOM when a delayed snapshot reports expiry", async () => {
  const browser = runBrowser();
  await waitUntil(() => browser.pending !== undefined);
  seedProtectedDom(browser.document);
  browser.pending?.resolve(new Response(undefined, { status: 401 }));
  await waitUntil(
    () =>
      browser.document.elements.get("connection")?.textContent ===
      "Session expired",
  );
  expect(browser.document.elements.get("raw-snapshot")?.textContent).toBe(
    "Session expired",
  );
  expect(browser.document.elements.get("sessions-count")?.textContent).toBe(
    "0",
  );
  expect(browser.document.elements.get("runtimes-count")?.textContent).toBe(
    "0",
  );
  expect(browser.document.elements.get("logout")?.disabled).toBe(true);
});
