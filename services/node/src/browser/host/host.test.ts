import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { it } from "@effect/vitest";
import { Clock, Duration, Effect, Fiber, Option } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect } from "vitest";

import {
  browserInstalled,
  PUBLIC_TEST_HOST,
  serveBrowserFixture,
  smallBrowserMemory,
  testBrowserAutomation,
  testBrowserNetwork,
} from "../../testing/network/index.js";
import type {
  BrowserAutomation,
  BrowserAutomationTarget,
} from "../automation/index.js";

import {
  type BrowserHostOptions,
  launchFailure,
  makeBrowserHost,
  truncateUtf8,
} from "./host.js";
import type { BrowserClosure } from "./policy.js";

const installed = await browserInstalled();
const automation = Option.getOrUndefined(
  await Effect.runPromise(testBrowserAutomation),
);

/** Every driver this machine can run: the built-in one, and the external CLI when its pinned release is on PATH. */
const drivers = [
  { automation: undefined, kind: "built_in" },
  ...(automation === undefined ? [] : [{ automation, kind: "external" }]),
] as const;

const failureCode = <TValue, TError extends { readonly code: string }>(
  effect: Effect.Effect<TValue, TError>,
) => Effect.map(Effect.flip(effect), ({ code }) => code);

const refOf = (snapshot: string, pattern: RegExp): string => {
  const line = snapshot.split("\n").find((row) => pattern.test(row)) ?? "";
  return /\bref=([^\],\s]+)/u.exec(line)?.[1] ?? "missing";
};

/** Whether a process with this ID still exists; signal 0 checks and sends nothing. */
const alive = (processId: number): boolean => {
  try {
    process.kill(processId, 0);
    return true;
  } catch {
    return false;
  }
};

/** The processes still running after up to two seconds of waiting for them to exit. */
const remaining = (
  processIds: readonly number[],
  attempts = 40,
): Effect.Effect<readonly number[]> =>
  Effect.suspend(() => {
    const running = processIds.filter(alive);
    return running.length === 0 || attempts === 0
      ? Effect.succeed(running)
      : Effect.sleep(Duration.millis(50)).pipe(
          Effect.andThen(remaining(running, attempts - 1)),
        );
  });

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

describe.skipIf(!installed).each(drivers)(
  "the Node's headless browser, $kind driver",
  ({ automation: cli, kind }) => {
    const host = (options: Partial<BrowserHostOptions> = {}) =>
      makeBrowserHost({
        ...(cli === undefined ? {} : { automation: cli }),
        memory: smallBrowserMemory,
        network: testBrowserNetwork,
        ...options,
      });

    it.live(
      "navigates, snapshots with refs, acts by ref and screenshots a local page",
      () =>
        Effect.gen(function* () {
          const { port } = yield* serveBrowserFixture;
          const browser = yield* host();
          const opened = yield* browser.open("session_a", "public");
          expect(opened).toMatchObject({ driver: kind, network: "public" });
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
          const flagged = yield* browser.act("session_a", {
            action: "select",
            ref: refOf(tree.snapshot, /combobox "Color"/u),
            values: ["--json"],
          });
          expect(flagged.page.title).toBe("Color --json");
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
      "refuses loopback for a public browser, behind a redirect or a clicked link, and reaches it for a private one",
      () =>
        Effect.gen(function* () {
          const fixture = yield* serveBrowserFixture;
          const port = String(fixture.port);
          const browser = yield* host();
          const loopback = `http://127.0.0.1:${port}/`;
          yield* browser.open("session_public", "public");
          expect(
            yield* failureCode(browser.navigate("session_public", loopback)),
          ).toBe("browser_navigation_blocked");
          expect(
            yield* failureCode(
              browser.navigate(
                "session_public",
                `http://${PUBLIC_TEST_HOST}:${port}/redirect/loopback`,
              ),
            ),
          ).toBe("browser_navigation_blocked");

          yield* browser.navigate(
            "session_public",
            `http://${PUBLIC_TEST_HOST}:${port}/link`,
          );
          const tree = yield* browser.snapshot("session_public", 32_768);
          yield* browser.act("session_public", {
            action: "click",
            ref: refOf(tree.snapshot, /link "Away"/u),
          });
          yield* Effect.sleep(Duration.millis(300));
          expect(fixture.loopbackRequests()).toBe(0);

          yield* browser.open("session_private", "private");
          const reached = yield* browser.navigate("session_private", loopback);
          expect(reached.page.title).toBe("Fixture");
          expect(fixture.loopbackRequests()).toBe(1);
        }).pipe(Effect.scoped),
      60_000,
    );

    it.live(
      "keeps each Session's cookies and page to its own browser",
      () =>
        Effect.gen(function* () {
          const { port } = yield* serveBrowserFixture;
          const site = `http://${PUBLIC_TEST_HOST}:${String(port)}`;
          const browser = yield* host();
          yield* browser.open("session_a", "public");
          yield* browser.open("session_b", "public");
          const set = yield* browser.navigate(
            "session_a",
            `${site}/cookie/set`,
          );
          expect(set.page.title).toBe("Cookie maia=a");
          const read = yield* browser.navigate("session_b", `${site}/cookie`);
          expect(read.page.title).toBe("Cookie none");

          yield* browser.navigate("session_a", `${site}/link`);
          yield* browser.navigate("session_b", `${site}/`);
          const a = yield* browser.snapshot("session_a", 32_768);
          const b = yield* browser.snapshot("session_b", 32_768);
          expect(a.snapshot).toContain('link "Away"');
          expect(a.snapshot).not.toContain('button "Go"');
          expect(b.snapshot).toContain('button "Go"');
          expect(b.snapshot).not.toContain('link "Away"');
        }).pipe(Effect.scoped),
      60_000,
    );

    it.live(
      "leaves no browser or driver process after a close or an idle close",
      () =>
        Effect.gen(function* () {
          const seen = new Set<number>();
          const directories = new Set<string>();
          const recorded: BrowserAutomation | undefined =
            cli === undefined
              ? undefined
              : {
                  run: (target, limits, command) =>
                    Effect.sync(() => directories.add(target.directory)).pipe(
                      Effect.andThen(cli.run(target, limits, command)),
                    ),
                };
          const browser = yield* makeBrowserHost({
            ...(recorded === undefined ? {} : { automation: recorded }),
            limits: {
              idleMilliseconds: 1,
              sampleIntervalMilliseconds: 3_600_000,
            },
            memory: (processIds) =>
              Effect.sync(() => {
                processIds.forEach((processId) => seen.add(processId));
                return Option.some(1024);
              }),
            network: testBrowserNetwork,
          });
          const daemons = () =>
            [...directories].map((directory) =>
              Number(readFileSync(join(directory, "maia.pid"), "utf8").trim()),
            );

          yield* browser.open("session_closed", "public");
          yield* browser.open("session_idle", "public");
          yield* browser.snapshot("session_closed", 2048);
          yield* browser.snapshot("session_idle", 2048);
          yield* browser.open("session_probe", "public");
          const processes = [...seen, ...daemons()];
          expect(seen.size).toBeGreaterThan(0);
          expect(directories.size).toBe(cli === undefined ? 0 : 3);
          expect(processes.every(alive)).toBe(true);

          yield* browser.close("session_closed");
          yield* browser.close("session_probe");
          yield* Effect.sleep(Duration.millis(5));
          yield* browser.reap;
          expect(yield* browser.openSessions).toEqual([]);
          expect(yield* remaining(processes)).toEqual([]);
          expect(
            [...directories].filter((directory) => existsSync(directory)),
          ).toEqual([]);
        }).pipe(Effect.scoped),
      60_000,
    );

    it.live(
      "closes a browser whose page never answers without waiting for it",
      () =>
        Effect.gen(function* () {
          const { port } = yield* serveBrowserFixture;
          const browser = yield* host({
            limits: { actionTimeoutMilliseconds: 30_000 },
          });
          yield* browser.open("session_a", "public");
          yield* browser.navigate(
            "session_a",
            `http://${PUBLIC_TEST_HOST}:${String(port)}/spin`,
          );
          const tree = yield* browser.snapshot("session_a", 32_768);
          const spinning = yield* Effect.forkChild(
            failureCode(
              browser.act("session_a", {
                action: "click",
                ref: refOf(tree.snapshot, /button "Spin"/u),
              }),
            ),
          );
          yield* Effect.sleep(Duration.millis(500));
          const started = yield* Clock.currentTimeMillis;
          expect(yield* browser.close("session_a")).toBe(true);
          const elapsed = (yield* Clock.currentTimeMillis) - started;
          expect(elapsed).toBeLessThan(10_000);
          expect(yield* Fiber.join(spinning)).toBe("browser_not_open");
          yield* browser.open("session_b", "public");
          expect(yield* browser.openSessions).toEqual(["session_b"]);
        }).pipe(Effect.scoped),
      60_000,
    );

    it.live(
      "refuses a browser past the Node's limit until one closes",
      () =>
        Effect.gen(function* () {
          const browser = yield* host({ limits: { maximumContexts: 1 } });
          yield* browser.open("session_one", "public");
          expect(
            yield* failureCode(browser.open("session_two", "public")),
          ).toBe("browser_limit_reached");
          yield* browser.close("session_one");
          yield* browser.open("session_two", "public");
          expect(yield* browser.openSessions).toEqual(["session_two"]);
        }).pipe(Effect.scoped),
      60_000,
    );

    it.effect(
      "closes a browser left idle past the timeout and says why",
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
      "refuses to open over the memory cap and closes every browser once they grow past it",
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
  },
);

describe.skipIf(!installed || automation === undefined)(
  "the external driver's snapshot",
  () => {
    it.live(
      "holds the interactive elements only",
      () =>
        Effect.gen(function* () {
          const { port } = yield* serveBrowserFixture;
          const browser = yield* makeBrowserHost({
            ...(automation === undefined ? {} : { automation }),
            memory: smallBrowserMemory,
            network: testBrowserNetwork,
          });
          yield* browser.open("session_a", "public");
          yield* browser.navigate(
            "session_a",
            `http://${PUBLIC_TEST_HOST}:${String(port)}/`,
          );
          const tree = yield* browser.snapshot("session_a", 32_768);
          expect(tree.snapshot).toContain('button "Go"');
          expect(tree.snapshot).not.toContain("Static paragraph text");
        }).pipe(Effect.scoped),
      60_000,
    );
  },
);

describe.skipIf(!installed || automation === undefined)(
  "the external driver's daemon",
  () => {
    it.live(
      "keeps its live-view stream off after the CLI starts a new daemon",
      () =>
        Effect.gen(function* () {
          const targets: BrowserAutomationTarget[] = [];
          const browser = yield* makeBrowserHost({
            ...(automation === undefined
              ? {}
              : {
                  automation: {
                    run: (target, limits, command) =>
                      Effect.sync(() => targets.push(target)).pipe(
                        Effect.andThen(automation.run(target, limits, command)),
                      ),
                  },
                }),
            memory: smallBrowserMemory,
            network: testBrowserNetwork,
          });
          yield* browser.open("session_a", "public");
          const [target] = targets;
          if (target === undefined || automation === undefined)
            return yield* Effect.die("The driver never ran.");
          const daemon = () =>
            Number(
              readFileSync(join(target.directory, "maia.pid"), "utf8").trim(),
            );
          const first = daemon();
          process.kill(first, "SIGKILL");
          expect(yield* remaining([first])).toEqual([]);
          yield* browser.snapshot("session_a", 2048);
          expect(daemon()).not.toBe(first);
          const status = yield* automation.run(
            target,
            { actionTimeoutMilliseconds: 10_000, idleMilliseconds: 60_000 },
            { arguments_: ["stream", "status"] },
          );
          expect(status.stdout).toContain('"enabled":false');
        }).pipe(Effect.scoped),
      60_000,
    );
  },
);

describe.skipIf(!installed || automation === undefined)(
  "the external driver's debugging port",
  () => {
    it.live(
      "is refused to every Session's browser, a private one included",
      () =>
        Effect.gen(function* () {
          const endpoints: string[] = [];
          const browser = yield* makeBrowserHost({
            ...(automation === undefined
              ? {}
              : {
                  automation: {
                    run: (target, limits, command) =>
                      Effect.sync(() => endpoints.push(target.endpoint)).pipe(
                        Effect.andThen(automation.run(target, limits, command)),
                      ),
                  },
                }),
            memory: smallBrowserMemory,
            network: testBrowserNetwork,
          });
          yield* browser.open("session_a", "public");
          yield* browser.open("session_b", "private");
          const ports = [...new Set(endpoints)].map(
            (endpoint) => new URL(endpoint).port,
          );
          expect(ports).toHaveLength(2);
          const refusals = yield* Effect.forEach(ports, (port) =>
            failureCode(
              browser.navigate(
                "session_b",
                `http://127.0.0.1:${port}/json/version`,
              ),
            ),
          );
          expect(refusals).toEqual([
            "browser_navigation_blocked",
            "browser_navigation_blocked",
          ]);
        }).pipe(Effect.scoped),
      60_000,
    );
  },
);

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
