import { mkdir, writeFile } from "node:fs/promises";

import { expect, type Page, test } from "@playwright/test";
import { Effect } from "effect";

import {
  type CockpitFixture,
  DOUBLE_FIXTURE,
  installCockpitFixture,
  recordedCalls,
  SCALE_FIXTURE,
} from "./cockpit-fixture";

const RESULTS = "../../.artifacts/cockpit-perf";

const percentile = (samples: readonly number[], rank: number): number => {
  const sorted = samples.toSorted((left, right) => left - right);
  return sorted[Math.max(0, Math.ceil(rank * sorted.length) - 1)] ?? 0;
};

const summary = (samples: readonly number[]) => ({
  count: samples.length,
  max: Math.round(Math.max(...samples) * 10) / 10,
  p50: Math.round(percentile(samples, 0.5) * 10) / 10,
  p95: Math.round(percentile(samples, 0.95) * 10) / 10,
});

/**
 * Starts `act` in the page and resolves after `probe` changed and the next
 * frame painted; fails after about ten seconds without a change.
 */
const latency = (
  page: Page,
  input: {
    readonly act:
      | { readonly character: string; readonly kind: "type" }
      | { readonly key: string; readonly kind: "key"; readonly mod: boolean };
    readonly probe: string;
  },
) =>
  page.evaluate(({ act, probe }) => {
    const read = () => {
      const element = document.querySelector(probe);
      return element === null
        ? ""
        : `${element.getAttribute("aria-label") ?? ""}|${element.textContent}`;
    };
    return new Promise<number>((resolve, reject) => {
      const before = read();
      const start = performance.now();
      if (act.kind === "key")
        document.body.dispatchEvent(
          new KeyboardEvent("keydown", {
            bubbles: true,
            ctrlKey: act.mod,
            key: act.key,
            metaKey: act.mod,
          }),
        );
      else {
        const field = document.activeElement;
        if (!(field instanceof HTMLInputElement)) {
          reject(new Error("No focused field."));
          return;
        }
        Object.getOwnPropertyDescriptor(
          HTMLInputElement.prototype,
          "value",
        )?.set?.call(field, `${field.value}${act.character}`);
        field.dispatchEvent(new Event("input", { bubbles: true }));
      }
      const frames = { left: 600 };
      const check = () => {
        frames.left -= 1;
        if (frames.left < 0) reject(new Error(`No change for ${probe}.`));
        else if (read() === before) requestAnimationFrame(check);
        else
          requestAnimationFrame(() => {
            resolve(performance.now() - start);
          });
      };
      check();
    });
  }, input);

const keyLatency = (
  page: Page,
  input: {
    readonly key: string;
    readonly mod?: boolean;
    readonly probe: string;
  },
) =>
  latency(page, {
    act: { key: input.key, kind: "key", mod: input.mod ?? false },
    probe: input.probe,
  });

const typeLatency = (
  page: Page,
  input: { readonly character: string; readonly probe: string },
) =>
  latency(page, {
    act: { character: input.character, kind: "type" },
    probe: input.probe,
  });

/** Runs `count` measurements one after another. */
const sequence = (
  count: number,
  measure: (index: number) => Promise<number>,
): Promise<number[]> =>
  Array.from({ length: count }, (_, index) => index).reduce<Promise<number[]>>(
    async (previous, index) => [...(await previous), await measure(index)],
    Promise.resolve([]),
  );

const measureFixture = async (
  page: Page,
  name: string,
  fixture: CockpitFixture,
) => {
  await Effect.runPromise(installCockpitFixture(page, fixture));
  const errors: string[] = [];
  page.on("pageerror", (error) => {
    errors.push(error.message);
  });
  const sessions =
    fixture.workspaces *
    fixture.projectsPerWorkspace *
    fixture.sessionsPerProject;
  await page.goto("/");
  await expect(
    page.getByRole("group", {
      exact: true,
      name: `Sessions: ${sessions.toLocaleString("en-US")}`,
    }),
  ).toBeVisible({ timeout: 30_000 });
  const loadedAt = await page.evaluate(() => performance.now());
  const recorded = await Effect.runPromise(recordedCalls(page));
  const reads = recorded.map((call) => call.method);
  await page.getByRole("button", { exact: true, name: "All Sessions" }).click();
  await expect(page).toHaveURL(/\/sessions$/u);
  await page.locator("body").click({ position: { x: 1, y: 1 } });
  // A page holds the rows that fit: walk down and back so each key moves.
  const triage = await sequence(40, (index) =>
    keyLatency(page, {
      key: index === 0 || index % 2 === 1 ? "j" : "k",
      probe: '[aria-label$=", selected"]',
    }),
  );
  const launcherOpen = await sequence(15, async () => {
    // A real key press: the page times from its own keydown to the paint.
    const timing = page.evaluate(
      () =>
        new Promise<number>((resolve) => {
          const start = { at: 0 };
          window.addEventListener(
            "keydown",
            () => {
              start.at = performance.now();
            },
            { capture: true, once: true },
          );
          const check = () => {
            if (
              document.querySelector(
                '[aria-label="Launcher"] [role="status"]',
              ) === null
            )
              requestAnimationFrame(check);
            else
              requestAnimationFrame(() => {
                resolve(performance.now() - start.at);
              });
          };
          check();
        }),
    );
    await page.keyboard.press("ControlOrMeta+k");
    const opened = await timing;
    await page.keyboard.press("Escape");
    // The closed launcher must leave the DOM before the next measurement.
    await page.waitForFunction(
      () => document.querySelector('[aria-label="Launcher"]') === null,
    );
    return opened;
  });
  await page.keyboard.press("ControlOrMeta+k");
  await expect(
    page.getByRole("dialog", { name: "Launcher" }).getByRole("textbox"),
  ).toBeFocused();
  const launcherSearch = await sequence(9, (index) =>
    typeLatency(page, {
      character: "session_5"[index] ?? "x",
      probe: '[aria-label="Launcher"] [role="status"]',
    }),
  );
  await page.keyboard.press("Escape");
  await page.getByRole("textbox", { name: "Search Sessions" }).click();
  const filter = await sequence(9, (index) =>
    typeLatency(page, {
      character: "Project 4"[index] ?? "x",
      probe: "#list-search-status",
    }),
  );
  const result = {
    filterKeyMs: summary(filter),
    fixture: name,
    launcherOpenMs: summary(launcherOpen),
    launcherSearchKeyMs: summary(launcherSearch),
    load: { allSessionsVisibleMs: Math.round(loadedAt) },
    projects: fixture.workspaces * fixture.projectsPerWorkspace,
    reads: Object.fromEntries(
      [...new Set(reads)].map((method) => [
        method,
        reads.filter((item) => item === method).length,
      ]),
    ),
    sessions,
    triageKeyMs: summary(triage),
    workspaces: fixture.workspaces,
  };
  await mkdir(RESULTS, { recursive: true });
  await writeFile(
    `${RESULTS}/${name}.json`,
    `${JSON.stringify(result, undefined, 2)}\n`,
  );
  test.info().annotations.push({
    description: JSON.stringify(result),
    type: "cockpit-performance",
  });
  expect(errors).toEqual([]);
  return result;
};

test.describe.configure({ mode: "serial" });

test("@desktop cockpit stays responsive with 24 Workspaces, 96 Projects and 1,056 Sessions", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const result = await measureFixture(page, "1x", SCALE_FIXTURE);
  // One bounded index load: no per-row stream and no per-Project poll.
  expect(result.reads["session.list"]).toBe(96);
  expect(result.reads["session.observe"]).toBeLessThanOrEqual(2);
  expect(result.triageKeyMs.p95).toBeLessThan(100);
});

test("@desktop cockpit stays responsive with the 2x fixture (48 / 192 / 2,112)", async ({
  page,
}) => {
  test.setTimeout(180_000);
  const result = await measureFixture(page, "2x", DOUBLE_FIXTURE);
  expect(result.reads["session.list"]).toBe(192);
  expect(result.triageKeyMs.p95).toBeLessThan(100);
});
