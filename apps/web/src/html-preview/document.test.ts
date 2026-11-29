import { createContext, runInContext } from "node:vm";

import { describe, expect, it } from "vitest";

import { FRAME_DOCUMENT } from "./document";
import { FRAME_META_POLICY } from "./policy";
import { MESSAGE } from "./protocol";

type Listener = (event: { data: unknown; source: unknown }) => void;

/** The document's own script, as the frame gets it: text, with nothing of this module behind it. */
const scriptOf = () =>
  /<script>(?<script>[\s\S]*)<\/script>/u.exec(FRAME_DOCUMENT)?.groups
    ?.script ?? "";

/**
 * Runs the document's script in an empty realm that stands for the frame:
 * its origin, the page that frames it, and a document that records what is
 * written over it.
 */
const frameOf = ({ origin = "null", top = false } = {}) => {
  const posts: { message: unknown; target: unknown }[] = [];
  const written: string[] = [];
  const listeners = new Set<Listener>();
  const observed: unknown[] = [];
  const host = {
    postMessage: (message: unknown, target: unknown) => {
      posts.push({ message, target });
    },
  };
  const root = { getBoundingClientRect: () => ({ height: 120.5 }) };
  const realm = createContext({
    addEventListener: (_name: string, listener: Listener) => {
      listeners.add(listener);
    },
    document: {
      close: () => written.push("<close>"),
      open: () => written.push("<open>"),
      querySelector: (name: string) =>
        name === "html" ? root : { scrollHeight: 300 },
      write: (html: string) => written.push(html),
    },
    observed,
    origin,
    parent: host,
    removeEventListener: (_name: string, listener: Listener) => {
      listeners.delete(listener);
    },
  });
  runInContext(
    `self = globalThis; ${top ? "parent = globalThis;" : ""} ResizeObserver = class { observe(target) { observed.push(target); } };`,
    realm,
  );
  runInContext(scriptOf(), realm);
  const send = (data: unknown, source: unknown = host) => {
    [...listeners].forEach((listener) => {
      listener({ data, source });
    });
  };
  return { host, listeners, observed, posts, root, send, written };
};

describe("the frame document", () => {
  it("carries its policy and one script, and nothing of the app", () => {
    expect(FRAME_DOCUMENT.startsWith("<!doctype html>")).toBe(true);
    expect(FRAME_DOCUMENT).toContain(
      `<meta http-equiv="Content-Security-Policy" content="${FRAME_META_POLICY}">`,
    );
    expect(FRAME_DOCUMENT.match(/<script/gu)).toHaveLength(1);
    expect(FRAME_DOCUMENT).not.toMatch(/src=|href=|import\(|fetch\(/u);
  });

  it("tells the page that frames it that it is ready, and waits", () => {
    const { listeners, posts, written } = frameOf();
    expect(posts).toEqual([{ message: { type: MESSAGE.ready }, target: "*" }]);
    expect(listeners.size).toBe(1);
    expect(written).toEqual([]);
  });

  it("says it is ready again when the page that frames it asks, and no one else", () => {
    const { posts, send, written } = frameOf();
    send({ type: MESSAGE.hello });
    send({ type: MESSAGE.hello }, { name: "stranger" });
    expect(posts).toEqual([
      { message: { type: MESSAGE.ready }, target: "*" },
      { message: { type: MESSAGE.ready }, target: "*" },
    ]);
    expect(written).toEqual([]);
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

  it("writes the HTML the page sends, once, then reports its height", () => {
    const { listeners, observed, posts, root, send, written } = frameOf();
    send({ html: "<p>page</p>", type: MESSAGE.render });
    expect(written).toEqual([
      "<open>",
      "<!doctype html><p>page</p>",
      "<close>",
    ]);
    expect(listeners.size).toBe(0);
    expect(observed).toEqual([root]);
    expect(posts.at(-1)).toEqual({
      message: { height: 300, type: MESSAGE.height },
      target: "*",
    });
  });

  it("leaves a document that names its own doctype as written", () => {
    const { send, written } = frameOf();
    const html = "\n<!DOCTYPE html><html><body><p>page</p></body></html>";
    send({ html, type: MESSAGE.render });
    expect(written).toEqual(["<open>", html, "<close>"]);
  });

  it("takes HTML from no window but the page that frames it", () => {
    const { listeners, send, written } = frameOf();
    send({ html: "<p>page</p>", type: MESSAGE.render }, { name: "stranger" });
    expect(written).toEqual([]);
    expect(listeners.size).toBe(1);
  });

  it("takes no other shape", () => {
    const { send, written } = frameOf();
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
    expect(written).toEqual([]);
  });
});
