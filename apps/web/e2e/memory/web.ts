/**
 * TEST INFRASTRUCTURE. The web app's memory run: a seeded test Node with
 * the stand-in Codex, the HTTPS front and the production Next server, driven
 * by one Chromium for `--minutes` minutes. Each cycle is the same
 * (`web-cycle.ts`): open a Project, switch its panel's tabs, open and close
 * the launcher, open two Sessions (one with the long transcript), switch to
 * the other Project, stream a 20-second turn on a Session the run started,
 * and come back. The Node restarts once halfway, so the page reconnects.
 * Each cycle ends on the same page, where the run collects garbage and
 * samples the JS heap, DOM nodes, event listeners, and the renderer's
 * resident memory and CPU time. A leak is a heap or a listener count that
 * keeps rising across the identical cycles.
 *
 *   node apps/web/e2e/memory/web.ts [--minutes 10] [--out run.json] [--snapshots dir]
 *
 * Build the Node, the CLI and the web app first (`pnpm --filter
 * "@maiaos/web..." --filter "@maiaos/node..." build`).
 */
import { type ChildProcess, spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import {
  type BrowserContext,
  type CDPSession,
  chromium,
  type Page,
} from "@playwright/test";

import { webPorts } from "../../scripts/ports.ts";
import { CODEX_DRIVER_SOURCE } from "../codex-driver.ts";
import {
  freshCode,
  signInUrl,
  type Stack,
  startStack,
  stopStack,
} from "../stack.ts";

import {
  descendantsOf,
  loadNow,
  NOISY_LOAD,
  processesWith,
  runsWith,
  sampleProcesses,
} from "./proc.ts";
import {
  conversation,
  cycle,
  type CycleInput,
  expect,
  heading,
  type Notes,
  placesOf,
  sessionIdOf,
  startLiveSession,
} from "./web-cycle.ts";

const argument = (name: string, fallback: string) => {
  const index = process.argv.indexOf(name);
  return index === -1 ? fallback : (process.argv[index + 1] ?? fallback);
};

const MINUTES = Number(argument("--minutes", "10"));
const OUT = argument("--out", "");
const SNAPSHOTS = argument("--snapshots", "");

const WEB_ROOT = fileURLToPath(new URL("../..", import.meta.url));
const SERVER = join(WEB_ROOT, ".next/standalone/apps/web/server.js");

/** One sample at the end of a cycle, on the same page each time. */
export type WebSample = {
  readonly cycle: number;
  readonly documents: number;
  readonly heapMiB: number;
  readonly listeners: number;
  readonly load: number;
  readonly nodes: number;
  readonly rendererCpuSeconds: number;
  readonly rendererRssMiB: number;
  readonly seconds: number;
};

const round = (value: number, places = 2) =>
  Math.round(value * 10 ** places) / 10 ** places;

/** Answers once the Next server serves `url`. */
const answers = (url: string) =>
  new Promise<boolean>((resolve) => {
    const asked = request(url, (response) => {
      response.resume();
      resolve((response.statusCode ?? 500) < 500);
    });
    asked.on("error", () => {
      resolve(false);
    });
    asked.end();
  });

const pause = (ms: number) =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

/** Asks `url` every half second, at most `tries` times, while the server runs. */
const answersWithin = async (
  url: string,
  child: ChildProcess,
  tries: number,
): Promise<boolean> => {
  if (await answers(url)) return true;
  if (tries <= 1 || child.exitCode !== null) return false;
  await pause(500);
  return answersWithin(url, child, tries - 1);
};

/** The production Next server on the checkout's e2e port, as the e2e run starts it. */
const startNext = async (port: number): Promise<ChildProcess> => {
  const child = spawn(process.execPath, [SERVER], {
    env: {
      ...process.env,
      ["HOSTNAME"]: "127.0.0.1",
      ["NEXT_TELEMETRY_DISABLED"]: "1",
      ["PORT"]: String(port),
    },
    stdio: "ignore",
  });
  const url = `http://127.0.0.1:${String(port)}/preview`;
  if (await answersWithin(url, child, 120)) return child;
  child.kill("SIGTERM");
  throw new Error("The Next server did not answer in time.");
};

/** What the samples read: the page's DevTools session and the browser's own profile folder. */
type Probe = {
  readonly cdp: CDPSession;
  readonly profile: string;
  readonly started: number;
};

/** Collects garbage twice, then reads the page's metrics and the renderer's memory and CPU. */
const sampleOf = async (probe: Probe, index: number): Promise<WebSample> => {
  await probe.cdp.send("HeapProfiler.collectGarbage");
  await probe.cdp.send("HeapProfiler.collectGarbage");
  const { metrics } = await probe.cdp.send("Performance.getMetrics");
  const metric = (name: string) =>
    metrics.find((entry) => entry.name === name)?.value ?? 0;
  const renderer = sampleProcesses(
    descendantsOf(processesWith([probe.profile])).filter((pid) =>
      runsWith(pid, "--type=renderer"),
    ),
  );
  return {
    cycle: index,
    documents: metric("Documents"),
    heapMiB: round(metric("JSHeapUsedSize") / 2 ** 20),
    listeners: metric("JSEventListeners"),
    load: round(loadNow(), 1),
    nodes: metric("Nodes"),
    rendererCpuSeconds: round(renderer.cpuSeconds, 1),
    rendererRssMiB: round(renderer.rssKiB / 1024, 1),
    seconds: Math.round((Date.now() - probe.started) / 1000),
  };
};

/** Writes a heap snapshot of the page, after a collection, to `name` under `--snapshots`. */
const snapshot = async (cdp: CDPSession, name: string) => {
  if (SNAPSHOTS === "") return;
  const chunks: string[] = [];
  const collect = ({ chunk }: { chunk: string }) => {
    chunks.push(chunk);
  };
  cdp.on("HeapProfiler.addHeapSnapshotChunk", collect);
  await cdp.send("HeapProfiler.collectGarbage");
  await cdp.send("HeapProfiler.takeHeapSnapshot", { reportProgress: false });
  cdp.off("HeapProfiler.addHeapSnapshotChunk", collect);
  await writeFile(join(SNAPSHOTS, name), chunks.join(""));
};

/** What the Node and the page hold of the streamed Session when a cycle fails. */
const explainFailure = async (input: CycleInput, index: number) => {
  await input.page.screenshot({
    path: join(tmpdir(), "maia-memory-failed.png"),
  });
  const held = await input.stack.node.client.readSessionHistory(
    {
      limit: 50,
      offset: 0,
      target: { kind: "session", sessionId: sessionIdOf(input.places.live) },
    },
    { messageId: `memory_failed_history_${String(index)}` },
  );
  const shown = await conversation(input.page).textContent();
  console.error(
    JSON.stringify({
      nodeHolds: held.messages
        .slice(-4)
        .map(({ index: at, text }) => ({ at, text })),
      pageShows: (shown ?? "").slice(-600),
    }),
  );
};

type Loop = CycleInput & {
  readonly deadline: number;
  readonly probe: Probe;
  readonly restartAt: number;
  readonly samples: WebSample[];
};

/** Runs cycles until the deadline; the first one past `restartAt` restarts the Node before it runs. */
const runCycles = async (loop: Loop, index: number): Promise<void> => {
  if (Date.now() >= loop.deadline) return;
  const restart = Date.now() >= loop.restartAt;
  if (restart) {
    console.info("restarting the Node");
    await loop.stack.node.restart();
  }
  await cycle(loop, index).catch(async (error: unknown) => {
    await explainFailure(loop, index);
    throw error;
  });
  const sample = await sampleOf(loop.probe, index);
  loop.samples.push(sample);
  console.info(JSON.stringify(sample));
  if (index === 1) await snapshot(loop.probe.cdp, "first.heapsnapshot");
  return runCycles(
    restart ? { ...loop, restartAt: Number.POSITIVE_INFINITY } : loop,
    index + 1,
  );
};

/** The growth from the first cycle, which warms caches, to the last. */
const report = (samples: readonly WebSample[]) => {
  const warm = samples[1] ?? samples[0];
  const last = samples.at(-1);
  if (warm === undefined || last === undefined) return {};
  return {
    heapGrowthMiB: round(last.heapMiB - warm.heapMiB),
    listenerGrowth: last.listeners - warm.listeners,
    nodeGrowth: last.nodes - warm.nodes,
    noisy: samples.some(({ load }) => load > NOISY_LOAD),
    rendererCpuSecondsPerMinute: round(
      ((last.rendererCpuSeconds - warm.rendererCpuSeconds) /
        Math.max(1, last.seconds - warm.seconds)) *
        60,
    ),
    rssGrowthMiB: round(last.rendererRssMiB - warm.rendererRssMiB),
  };
};

/** Signs the page in, starts the streamed Session and opens the first Project. */
const openPage = async (context: BrowserContext, stack: Stack) => {
  const page = context.pages()[0] ?? (await context.newPage());
  page.setDefaultTimeout(30_000);
  await page.goto(signInUrl(stack, await freshCode(stack)));
  await expect(page.getByTestId("sign-in-return")).toBeVisible();
  const found = placesOf(stack);
  const live = await startLiveSession(page, found.newSession);
  await page.goto(found.web);
  await expect(heading(page, "Web fixture")).toBeVisible();
  return { page, places: { ...found, live } };
};

/** Prints the summary and writes the samples to `--out`. */
const finish = async (
  samples: readonly WebSample[],
  notes: Notes & { readonly errors: readonly string[] },
) => {
  const summary = { ...report(samples), ...notes, minutes: MINUTES };
  console.info(JSON.stringify(summary));
  if (OUT === "") return;
  await writeFile(
    OUT,
    `${JSON.stringify({ samples, summary }, undefined, 2)}\n`,
  );
};

/** Collects the page's errors and opens its DevTools session for the samples. */
const watch = async (context: BrowserContext, page: Page, profile: string) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => {
    errors.push(error.message);
  });
  const cdp = await context.newCDPSession(page);
  await cdp.send("Performance.enable");
  return { errors, probe: { cdp, profile, started: Date.now() } };
};

/** Measures one signed-in page for `MINUTES` minutes and writes the samples. */
const measure = async (
  context: BrowserContext,
  stack: Stack,
  profile: string,
) => {
  const { page, places } = await openPage(context, stack);
  const { errors, probe } = await watch(context, page, profile);
  const samples = [await sampleOf(probe, 0)];
  const notes = { lost: [], retried: [] };
  const span = MINUTES * 60_000;
  await runCycles(
    {
      deadline: probe.started + span,
      notes,
      page,
      places,
      probe,
      restartAt: probe.started + span / 2,
      samples,
      stack,
    },
    1,
  );
  await snapshot(probe.cdp, "last.heapsnapshot");
  await finish(samples, { errors, ...notes });
};

const run = async () => {
  const port = webPorts().e2e.next;
  const next = await startNext(port);
  const profile = await mkdtemp(join(tmpdir(), "maia-memory-chrome-"));
  const opened: { context?: BrowserContext; stack?: Stack } = {};
  try {
    opened.stack = await startStack({ codexDriver: CODEX_DRIVER_SOURCE }, port);
    opened.context = await chromium.launchPersistentContext(profile, {
      ignoreHTTPSErrors: true,
      viewport: { height: 900, width: 1440 },
    });
    await measure(opened.context, opened.stack, profile);
  } finally {
    await opened.context?.close();
    await stopStack(opened.stack);
    next.kill("SIGTERM");
    await rm(profile, { force: true, recursive: true });
  }
};

await run();
