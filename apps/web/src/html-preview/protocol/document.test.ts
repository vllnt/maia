import { createContext, runInContext } from "node:vm";

import { describe, expect, it } from "vitest";

import { FRAME_DOCUMENT, PAGE_START } from "./document";
import { FRAME_META_POLICY, FRAME_PATH } from "./policy";
import { MESSAGE } from "./protocol";

type Listener = (event: { data: unknown; source: unknown }) => void;

type Loaded = { readonly listener: () => void; readonly once: boolean };

/** The text of the frame document's one script, which the document writes itself. */
const scriptIn = (html: string) => {
  const start = html.indexOf("<script>");
  const end = html.lastIndexOf("</script>");
  return start < 0 || end < start ? "" : html.slice(start + 8, end);
};

/** The frame the document's script makes for the page: its attributes and its `load` listeners. */
const innerOf = () => {
  const attributes: Record<string, string> = {};
  const loaded: Loaded[] = [];
  const element = {
    addEventListener: (
      _name: string,
      listener: () => void,
      options?: { once?: boolean },
    ) => {
      loaded.push({ listener, once: options?.once === true });
    },
    attributes,
    contentWindow: undefined as unknown,
    isConnected: false,
    referrerPolicy: "",
    setAttribute: (name: string, value: string) => {
      attributes[name] = value;
    },
    srcdoc: "",
    title: "",
  };
  /** One `load` of the frame, as a browser tells its listeners. */
  const load = () => {
    loaded.splice(0).forEach((each) => {
      if (!each.once) loaded.push(each);
      each.listener();
    });
  };
  return { element, load };
};

/**
 * Runs the document's script in an empty realm that stands for the frame:
 * its origin, the page that frames it, and a document that makes one frame
 * and records where it goes.
 */
const frameOf = ({ origin = "null", top = false } = {}) => {
  const posts: { message: unknown; target: unknown }[] = [];
  const listeners = new Map<string, Listener[]>();
  const appended: unknown[] = [];
  const page = { name: "the page's window" };
  const inner = innerOf();
  const host = {
    postMessage: (message: unknown, target: unknown) => {
      posts.push({ message, target });
    },
  };
  const realm = createContext({
    addEventListener: (name: string, listener: Listener) => {
      listeners.set(name, [...(listeners.get(name) ?? []), listener]);
    },
    document: {
      body: {
        append: (node: unknown) => {
          appended.push(node);
          inner.element.isConnected = true;
          inner.element.contentWindow = page;
        },
      },
      createElement: () => inner.element,
    },
    origin,
    parent: host,
  });
  runInContext(
    `self = globalThis; ${top ? "parent = globalThis;" : ""}`,
    realm,
  );
  runInContext(scriptIn(FRAME_DOCUMENT), realm);
  const fire = (name: string, data?: unknown, source: unknown = host) => {
    (listeners.get(name) ?? []).forEach((listener) => {
      listener({ data, source });
    });
  };
  const send = (data: unknown, source: unknown = host) => {
    fire("message", data, source);
  };
  return { appended, fire, host, inner, listeners, page, posts, send };
};

const left = { message: { type: MESSAGE.left }, target: "*" };

describe("the frame document", () => {
  /**
   * The app serves the document as a static file, so the standalone server
   * and a static export both hold it as the same bytes. `pnpm test -u`
   * rewrites the file after a change here; CI fails when it drifts.
   */
  it("is the file the app serves at its path", async () => {
    await expect(FRAME_DOCUMENT).toMatchFileSnapshot(
      `../../../public${FRAME_PATH}`,
    );
  });

  it("carries its policy and one script, and nothing of the app", () => {
    expect(FRAME_DOCUMENT.startsWith("<!doctype html>")).toBe(true);
    expect(FRAME_DOCUMENT).toContain(
      `<meta http-equiv="Content-Security-Policy" content="${FRAME_META_POLICY}">`,
    );
    expect(FRAME_DOCUMENT.match(/<script/gu)).toHaveLength(1);
    expect(FRAME_DOCUMENT.match(/<\/script/gu)).toHaveLength(1);
    expect(FRAME_DOCUMENT).not.toMatch(/src=|href=|import\(|fetch\(/u);
  });

  it("tells the page that frames it that it is ready, and waits", () => {
    const { appended, listeners, posts } = frameOf();
    expect(posts).toEqual([{ message: { type: MESSAGE.ready }, target: "*" }]);
    expect(listeners.get("message")).toHaveLength(1);
    expect(appended).toEqual([]);
  });

  it("says it is ready again when the page that frames it asks, and no one else", () => {
    const { appended, posts, send } = frameOf();
    send({ type: MESSAGE.hello });
    send({ type: MESSAGE.hello }, { name: "stranger" });
    expect(posts).toEqual([
      { message: { type: MESSAGE.ready }, target: "*" },
      { message: { type: MESSAGE.ready }, target: "*" },
    ]);
    expect(appended).toEqual([]);
  });

  it("does nothing with the app's origin: a host that loads it unsandboxed shows nothing", () => {
    const { listeners, posts } = frameOf({ origin: "https://app.example" });
    expect(posts).toEqual([]);
    expect(listeners.size).toBe(0);
  });

  it("does nothing as a page of its own", () => {
    const { listeners, posts } = frameOf({ top: true });
    expect(posts).toEqual([]);
    expect(listeners.size).toBe(0);
  });

  it("puts the HTML the page sends in a sandboxed frame of its own, once", () => {
    const { appended, inner, send } = frameOf();
    send({ html: "<p>page</p>", type: MESSAGE.render });
    send({ html: "<p>other</p>", type: MESSAGE.render });
    expect(appended).toEqual([inner.element]);
    expect(inner.element.srcdoc).toBe(`${PAGE_START}<p>page</p>`);
    expect(inner.element.attributes).toEqual({ sandbox: "allow-scripts" });
    expect(inner.element.referrerPolicy).toBe("no-referrer");
    expect(inner.element.title).toBe("Page");
  });

  it("puts a page sent with scripts off in a frame with an empty sandbox, under the doctype alone", () => {
    const { appended, inner, send } = frameOf();
    send({ html: "<p>file</p>", scripts: false, type: MESSAGE.render });
    expect(appended).toEqual([inner.element]);
    expect(inner.element.srcdoc).toBe("<!doctype html><p>file</p>");
    expect(inner.element.attributes).toEqual({ sandbox: "" });
  });

  it("keeps scripts on for any value of scripts but false", () => {
    const { inner, send } = frameOf();
    send({ html: "<p>page</p>", scripts: "false", type: MESSAGE.render });
    expect(inner.element.attributes).toEqual({ sandbox: "allow-scripts" });
    expect(inner.element.srcdoc).toBe(`${PAGE_START}<p>page</p>`);
  });

  it("passes on the height its page reports, and nothing else its page says", () => {
    const { page, posts, send } = frameOf();
    send(300.5, page);
    send(300.5, JSON.parse("null"));
    expect(posts).toHaveLength(1);
    send({ html: "<p>page</p>", type: MESSAGE.render });
    send(300.5, page);
    send("300", page);
    send({ type: MESSAGE.left }, page);
    send({ html: "<p>spoofed</p>", type: MESSAGE.render }, page);
    expect(posts.slice(1)).toEqual([
      { message: { height: 300.5, type: MESSAGE.height }, target: "*" },
    ]);
  });

  it("says its page left when the page's frame loads a second time", () => {
    const { inner, posts, send } = frameOf();
    send({ html: "<p>page</p>", type: MESSAGE.render });
    inner.load();
    expect(posts).not.toContainEqual(left);
    inner.load();
    expect(posts.at(-1)).toEqual(left);
  });

  it("says its page left when its policy stops the page's frame from going elsewhere", () => {
    const { fire, posts, send } = frameOf();
    send({ html: "<p>page</p>", type: MESSAGE.render });
    fire("securitypolicyviolation");
    expect(posts.at(-1)).toEqual(left);
  });

  it("takes HTML from no window but the page that frames it", () => {
    const { appended, send } = frameOf();
    send({ html: "<p>page</p>", type: MESSAGE.render }, { name: "stranger" });
    expect(appended).toEqual([]);
  });

  it("takes no other shape", () => {
    const { appended, send } = frameOf();
    const shapes: readonly unknown[] = [
      undefined,
      JSON.parse("null"),
      "<p>page</p>",
      {},
      { html: "<p>page</p>" },
      { html: "<p>page</p>", type: MESSAGE.ready },
      { html: 1, type: MESSAGE.render },
      { type: MESSAGE.render },
    ];
    shapes.forEach((shape) => {
      send(shape);
    });
    expect(appended).toEqual([]);
  });
});

/** Runs the script every page starts with, in a realm that stands for the page. */
const pageOf = () => {
  const posts: { message: unknown; target: unknown }[] = [];
  const observed: unknown[] = [];
  const removed: true[] = [];
  const root = { getBoundingClientRect: () => ({ height: 120.5 }) };
  const parsed: (() => void)[] = [];
  const realm = createContext({
    addEventListener: (name: string, listener: () => void) => {
      if (name === "DOMContentLoaded") parsed.push(listener);
    },
    document: {
      currentScript: { remove: () => removed.push(true) },
      querySelector: (name: string) =>
        name === "html" ? root : { scrollHeight: 300 },
    },
    observed,
    parent: {
      postMessage: (message: unknown, target: unknown) => {
        posts.push({ message, target });
      },
    },
  });
  runInContext(
    "resized = []; ResizeObserver = class { constructor(report) { resized.push(report); } observe(target) { observed.push(target); } };",
    realm,
  );
  runInContext(scriptIn(PAGE_START), realm);
  const resize = () => {
    runInContext("resized.forEach((report) => { report(); });", realm);
  };
  /** The browser has read the whole page. */
  const parse = () => {
    parsed.forEach((listener) => {
      listener();
    });
  };
  return { observed, parse, posts, removed, resize, root };
};

describe("the start of every page", () => {
  it("names a doctype, so a fragment lays out as tall as its content", () => {
    expect(PAGE_START.startsWith("<!doctype html><script>")).toBe(true);
    expect(PAGE_START.endsWith("</script>")).toBe(true);
  });

  it("tells the frame around it how tall the page is, once the page is whole and each time its size changes", () => {
    const { observed, parse, posts, removed, resize, root } = pageOf();
    expect(observed).toEqual([root]);
    expect(removed).toEqual([true]);
    expect(posts).toEqual([]);
    parse();
    expect(posts).toEqual([{ message: 300, target: "*" }]);
    resize();
    expect(posts).toHaveLength(2);
  });
});
