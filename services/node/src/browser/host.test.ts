import { it } from "@effect/vitest";
import { Duration, Effect, Option } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect } from "vitest";

import {
  browserInstalled,
  PUBLIC_TEST_HOST,
  serveBrowserFixture,
  smallBrowserMemory,
  testBrowserNetwork,
} from "../testing/browser.js";

import {
  type BrowserHostOptions,
  launchFailure,
  makeBrowserHost,
  truncateUtf8,
} from "./host.js";
import type { BrowserClosure } from "./policy.js";

const installed = await browserInstalled();

const host = (options: Partial<BrowserHostOptions> = {}) =>
  makeBrowserHost({
    memory: smallBrowserMemory,
    network: testBrowserNetwork,
    ...options,
  });

const failureCode = <TValue, TError extends { readonly code: string }>(
  effect: Effect.Effect<TValue, TError>,
) => Effect.map(Effect.flip(effect), ({ code }) => code);

const refOf = (snapshot: string, pattern: RegExp): string => {
  const line = snapshot.split("\n").find((row) => pattern.test(row)) ?? "";
  return /\[ref=([^\]]+)\]/u.exec(line)?.[1] ?? "missing";
};

describe("truncateUtf8", () => {
  it("cuts at the last whole line within the byte budget", () => {
    expect(truncateUtf8("one\ntwo\nthree", 100)).toEqual({
      text: "one\ntwo\nthree",
      truncated: false,
    });
    expect(truncateUtf8("one\ntwo\nthree", 9)).toEqual({
      text: "one\ntwo",
      truncated: true,
    });
    expect(truncateUtf8("ééé", 3)).toEqual({ text: "é", truncated: true });
  });
});

describe.skipIf(!installed)("the Node's headless browser", () => {
  it.live(
    "navigates, snapshots with refs, acts by ref and screenshots a local page",
    () =>
      Effect.gen(function* () {
        const port = yield* serveBrowserFixture;
        const browser = yield* host();
        const opened = yield* browser.open("session_a", "public");
        expect(opened.network).toBe("public");
        const loaded = yield* browser.navigate(
          "session_a",
          `http://${PUBLIC_TEST_HOST}:${String(port)}/`,
        );
        expect(loaded).toMatchObject({
          page: { title: "Fixture" },
          status: 200,
        });

        const tree = yield* browser.snapshot("session_a", 32_768);
        expect(tree.truncated).toBe(false);
        expect(tree.snapshot).toContain('button "Go"');

        yield* browser.act("session_a", {
          action: "click",
          ref: refOf(tree.snapshot, /button "Go"/u),
        });
        const typed = yield* browser.act("session_a", {
          action: "type",
          ref: refOf(tree.snapshot, /textbox "Name"/u),
          submit: true,
          text: "Ada",
        });
        expect(typed.page.title).toBe("Sent Ada");
        const selected = yield* browser.act("session_a", {
          action: "select",
          ref: refOf(tree.snapshot, /combobox "Color"/u),
          values: ["blue"],
        });
        expect(selected.page.title).toBe("Color blue");
        expect(
          yield* failureCode(
            browser.act("session_a", { action: "click", ref: "e9999" }),
          ),
        ).toBe("browser_ref_not_found");

        const short = yield* browser.snapshot("session_a", 1024);
        expect(
          new TextEncoder().encode(short.snapshot).byteLength,
        ).toBeLessThanOrEqual(1024);

        const shot = yield* browser.screenshot("session_a", false);
        expect(Buffer.from(shot.png.subarray(0, 4)).toString("hex")).toBe(
          "89504e47",
        );

        expect(yield* browser.close("session_a")).toBe(true);
        expect(yield* browser.close("session_a")).toBe(false);
        expect(yield* failureCode(browser.snapshot("session_a", 2048))).toBe(
          "browser_not_open",
        );
        expect(yield* browser.openSessions).toEqual([]);
      }).pipe(Effect.scoped),
    60_000,
  );

  it.live(
    "refuses loopback for a public browser, also behind a redirect, and reaches it for a private one",
    () =>
      Effect.gen(function* () {
        const port = yield* serveBrowserFixture;
        const browser = yield* host();
        const loopback = `http://127.0.0.1:${String(port)}/`;
        yield* browser.open("session_public", "public");
        expect(
          yield* failureCode(browser.navigate("session_public", loopback)),
        ).toBe("browser_navigation_blocked");
        expect(
          yield* failureCode(
            browser.navigate(
              "session_public",
              `http://${PUBLIC_TEST_HOST}:${String(port)}/redirect?to=${encodeURIComponent(loopback)}`,
            ),
          ),
        ).toBe("browser_navigation_blocked");

        yield* browser.open("session_private", "private");
        const reached = yield* browser.navigate("session_private", loopback);
        expect(reached.page.title).toBe("Fixture");
      }).pipe(Effect.scoped),
    60_000,
  );

  it.live(
    "refuses a context past the Node's limit until one closes",
    () =>
      Effect.gen(function* () {
        const browser = yield* host({ limits: { maximumContexts: 1 } });
        yield* browser.open("session_one", "public");
        expect(yield* failureCode(browser.open("session_two", "public"))).toBe(
          "browser_limit_reached",
        );
        yield* browser.close("session_one");
        yield* browser.open("session_two", "public");
        expect(yield* browser.openSessions).toEqual(["session_two"]);
      }).pipe(Effect.scoped),
    60_000,
  );

  it.effect(
    "closes a context left idle past the timeout and says why",
    () =>
      Effect.gen(function* () {
        const closed: [string, BrowserClosure][] = [];
        const browser = yield* host({
          limits: {
            idleMilliseconds: 60_000,
            sampleIntervalMilliseconds: 3_600_000,
          },
          onClosed: (sessionId, reason) =>
            Effect.sync(() => {
              closed.push([sessionId, reason]);
            }),
        });
        yield* browser.open("session_idle", "public");
        yield* TestClock.adjust(Duration.seconds(59));
        yield* browser.reap;
        expect(yield* browser.openSessions).toEqual(["session_idle"]);
        yield* TestClock.adjust(Duration.seconds(1));
        yield* browser.reap;
        expect(yield* browser.openSessions).toEqual([]);
        expect(closed).toEqual([["session_idle", "idle"]]);
      }).pipe(Effect.scoped),
    60_000,
  );

  it.live(
    "refuses to open over the memory cap and closes every context once the browser grows past it",
    () =>
      Effect.gen(function* () {
        let resident = Option.some(1024);
        const closed: [string, BrowserClosure][] = [];
        const browser = yield* host({
          limits: { maximumMemoryBytes: 4096 },
          memory: () => Effect.sync(() => resident),
          onClosed: (sessionId, reason) =>
            Effect.sync(() => {
              closed.push([sessionId, reason]);
            }),
        });
        yield* browser.open("session_a", "public");
        resident = Option.some(8192);
        expect(yield* failureCode(browser.open("session_b", "public"))).toBe(
          "browser_unavailable",
        );
        yield* browser.reap;
        expect(yield* browser.openSessions).toEqual([]);
        expect(closed).toEqual([["session_a", "memory"]]);
        resident = Option.none();
        yield* browser.open("session_c", "public");
        expect(yield* failureCode(browser.open("session_d", "public"))).toBe(
          "browser_unavailable",
        );
      }).pipe(Effect.scoped),
    60_000,
  );
});

describe("a Node without Playwright's Chromium", () => {
  it("answers browser_not_installed, and browser_unavailable for any other launch failure", async () => {
    const { chromium } = await import("playwright-core");
    const missing: unknown = await chromium
      .launch({ executablePath: "/nonexistent/maia-chromium" })
      .then(
        (browser) => browser.close(),
        (error: unknown) => error,
      );
    expect(launchFailure(missing).code).toBe("browser_not_installed");
    expect(
      launchFailure(new Error("Cannot find package 'playwright-core'")).code,
    ).toBe("browser_not_installed");
    expect(launchFailure(new Error("Target closed")).code).toBe(
      "browser_unavailable",
    );
  });
});
