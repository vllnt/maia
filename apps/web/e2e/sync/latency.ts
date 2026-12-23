/**
 * TEST INFRASTRUCTURE. SYNC-HIDDEN: how long a change the CLI makes takes to
 * show in the web app, and in the Desktop app while a person keeps that app
 * hidden or minimized. A seeded test Node with the stand-in Codex, the HTTPS
 * front and the production Next server; one Chromium page; and the Desktop
 * dev build with its timing probe (`dev-sync-probe`), which launches without
 * taking focus and stays hidden or minimized for the whole run.
 *
 * Both pages stay on one screen per phase, as a person leaves them: the
 * Workspace Home while the CLI creates Sessions and renames one, then that
 * Session while the CLI sends it messages. Each run makes one change; both
 * pages stamp, inside the page, the time their text first holds it, and a
 * run's latency runs from the Node's receipt (`createdAt`) to that stamp.
 * The run prints each sample and the p50 and p95 per client and change, and
 * fails when a client's p95 over all its runs passes `--budget`
 * milliseconds. It fails if the Desktop app is in front at launch or after
 * any run.
 *
 *   node apps/web/e2e/sync/latency.ts [--runs 20] [--state hidden|minimized]
 *     [--gap 10] [--window 15] [--deadline 120] [--idle 0] [--budget 5000]
 *     [--binary <probe build>] [--out run.json] [--remote]
 *
 * `--remote` measures the Desktop app showing a Node other than its own: a
 * second test Node the first registers as a remote one (`remote.ts`). The
 * app's Home picks that Node, and the CLI changes it; the run measures the
 * Home phase alone, in the app alone, as the browser page and the Session
 * screen stay on the first Node.
 *
 * `--runs` counts per change. Build the Desktop probe first (`node
 * apps/web/e2e/sync/latency.ts --build` builds it and exits; its static
 * export replaces the standalone server), then the Node, the CLI and the
 * web app (`pnpm --filter "@maiaos/web..." --filter "@maiaos/node..."
 * build`).
 */
import { writeFile } from "node:fs/promises";
import process from "node:process";

import { type Browser, chromium, type Page } from "@playwright/test";

import { webPorts } from "../../scripts/front/ports.ts";
import { CODEX_DRIVER_SOURCE } from "../codex/codex-driver.ts";
import { seedBare } from "../seed/seed.ts";
import { startNext } from "../stack/next-server.ts";
import { runCli, type TestNode } from "../stack/node.ts";
import {
  freshCode,
  signInUrl,
  startSeeded,
  stopStack,
  workspaceUrl,
} from "../stack/stack.ts";

import {
  buildDesktop,
  type DesktopApp,
  launchDesktop,
  type LaunchState,
  PROBE_BINARY,
} from "./desktop.ts";
import { recordOf, stampsOf } from "./probe.ts";
import { REMOTE_KEY, type RemoteNode, startRemote } from "./remote.ts";
import { type Sample, summaryOf } from "./summary.ts";

const argument = (name: string, fallback: string) => {
  const index = process.argv.indexOf(name);
  return index === -1 ? fallback : (process.argv[index + 1] ?? fallback);
};

const seconds = (name: string, fallback: string) =>
  Number(argument(name, fallback)) * 1000;

const STATE: LaunchState =
  argument("--state", "hidden") === "minimized" ? "minimized" : "hidden";

const OPTIONS = {
  /** Another probe build to run, such as a copy built from the base branch. */
  binary: argument("--binary", PROBE_BINARY),
  budgetMs: Number(argument("--budget", "0")),
  /** How long a run waits for both pages before it counts the change as missed. */
  deadlineMs: seconds("--deadline", "120"),
  gapMs: seconds("--gap", "10"),
  idleMs: seconds("--idle", "0"),
  out: argument("--out", ""),
  remote: process.argv.includes("--remote"),
  runs: Number(argument("--runs", "20")),
  state: STATE,
  windowMs: seconds("--window", "15"),
};

/** How long a page settles on a new screen before the phase's first change. */
const SETTLE_MS = 8000;

const pause = (ms: number) =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

/** Runs `step` for each index below `count`, one after the other. */
const each = async (
  count: number,
  step: (index: number) => Promise<void>,
  index = 0,
): Promise<void> => {
  if (index >= count) return;
  await step(index);
  return each(count, step, index + 1);
};

/** The first Session a CLI answer names. */
const sessionIdOf = (stdout: string) => {
  const id = /"id":"(session_[0-9a-f]+)","type":"session"/u.exec(stdout)?.[1];
  if (id === undefined) throw new Error("The CLI answer names no Session.");
  return id;
};

/**
 * The `createdAt` of the first receipt in a CLI answer, at any depth: its
 * `receipt`, or the earliest of its `receipts` (`session create` answers
 * with one receipt per step: create, then start).
 */
const receiptAtOf = (value: unknown): unknown => {
  const record = recordOf(value);
  const steps = Object.values(recordOf(record.receipts))
    .map((receipt) => recordOf(receipt).createdAt)
    .filter((at): at is string => typeof at === "string")
    .toSorted();
  const at = recordOf(record.receipt).createdAt ?? steps[0];
  return at ?? Object.values(record).map(receiptAtOf).find(Boolean);
};

/**
 * When the Node committed the change: its receipt's `createdAt`, on this
 * machine's clock. A page can show the change before the CLI exits, so the
 * run starts here, not at the exit; an answer without one fails the run.
 */
const committedAt = (stdout: string) => {
  const at = receiptAtOf(JSON.parse(stdout));
  if (typeof at !== "string" || Number.isNaN(Date.parse(at)))
    throw new Error(
      `The CLI answer holds no receipt time: ${stdout.slice(0, 800)}`,
    );
  return Date.parse(at);
};

/** A Session's revision, as `session show` prints it. */
const revisionOf = (stdout: string) => {
  const revision = /"revision":"(\d+)"/u.exec(stdout)?.[1];
  if (revision === undefined) throw new Error("No Session revision.");
  return revision;
};

/** A CLI command's JSON answer. */
type Cli = (cliArguments: readonly string[], input?: string) => Promise<string>;

/** What one measurement run holds. */
type Run = {
  readonly cli: Cli;
  readonly desktop: DesktopApp;
  /** The browser page; none in the remote case. */
  readonly page?: Page;
  readonly samples: Sample[];
  /** The stamping script, from the Desktop probe, that the web page runs too. */
  readonly source: string;
  /** The next change's text, which both pages watch already. */
  readonly texts: { count: number; next: string };
};

const webSeenAt = async (
  page: Page | undefined,
  text: string,
  until: number,
): Promise<number | undefined> => {
  if (page === undefined) return undefined;
  const seen = await page.evaluate((): unknown => {
    const probe: unknown = Reflect.get(window, "__maiaSyncProbe");
    return typeof probe === "object" && probe !== null
      ? Reflect.get(probe, "seen")
      : {};
  });
  const at = stampsOf(seen)[text];
  if (at !== undefined || Date.now() > until) return at;
  await pause(250);
  return webSeenAt(page, text, until);
};

/**
 * When the app's page first showed `text`. Each read runs a script on the
 * app's main thread and so wakes the app: the first read comes a whole
 * window after the change, and the next one when the change still has not
 * shown. The stamp is the page's own, so a late read never makes a run look
 * slower. `readMs` says how long the last read took to answer.
 */
const desktopSeenAt = async (
  desktop: DesktopApp,
  text: string,
  { readAt, until }: { readonly readAt: number; readonly until: number },
): Promise<{ at?: number; readMs: number }> => {
  await pause(Math.max(0, readAt - Date.now()));
  const started = Date.now();
  const seen = await desktop.seen().catch(() => stampsOf({}));
  const at = seen[text];
  const readMs = Date.now() - started;
  if (at !== undefined) return { at, readMs };
  if (Date.now() > until) return { readMs };
  return desktopSeenAt(desktop, text, {
    readAt: readAt + OPTIONS.windowMs,
    until,
  });
};

/** Watches the next run's text in both pages, then lets the app idle a gap before the change. */
const armNext = async (run: Run) => {
  run.texts.count += 1;
  run.texts.next = `sync-${String(run.texts.count)}-${Date.now().toString(36)}`;
  await run.page?.evaluate(`${run.source}(${JSON.stringify(run.texts.next)})`);
  await run.desktop.watch(run.texts.next);
  await pause(OPTIONS.gapMs);
};

/** One run: one change, and when each page showed it. */
const measure = async (
  run: Run,
  label: { readonly index: number; readonly kind: string },
  change: (text: string) => Promise<string>,
) => {
  const text = run.texts.next;
  const at = committedAt(await change(text));
  const until = at + OPTIONS.deadlineMs;
  const [web, app] = await Promise.all([
    webSeenAt(run.page, text, until),
    desktopSeenAt(run.desktop, text, { readAt: at + OPTIONS.windowMs, until }),
  ]);
  const sample: Sample = {
    ...label,
    appState: await run.desktop.state(),
    desktopReadMs: app.readMs,
    ...(app.at === undefined ? {} : { desktopMs: app.at - at }),
    ...(web === undefined ? {} : { webMs: web - at }),
  };
  if (app.at === undefined)
    console.error(JSON.stringify(await run.desktop.text().catch(String)));
  run.desktop.expectBehind();
  run.samples.push(sample);
  console.info(JSON.stringify(sample));
  await armNext(run);
};

/**
 * What the hidden or minimized app uses while nothing changes, over
 * `--idle` seconds on the Workspace Home: CPU seconds and idle wakeups of
 * its process and its WebKit helpers, per minute.
 */
const idleOf = async (desktop: DesktopApp) => {
  if (OPTIONS.idleMs <= 0) return;
  const before = desktop.usage();
  await pause(OPTIONS.idleMs);
  const after = desktop.usage();
  const minutes = OPTIONS.idleMs / 60_000;
  const idle = {
    cpuSecondsPerMinute: (after.cpuSeconds - before.cpuSeconds) / minutes,
    idleWakeupsPerMinute: (after.idleWakeups - before.idleWakeups) / minutes,
    seconds: OPTIONS.idleMs / 1000,
  };
  console.info(JSON.stringify({ idle }));
  return idle;
};

type Stack = Awaited<ReturnType<typeof startStack>>;

const startStack = async (nextPort: number) =>
  startSeeded(
    async (node) => seedBare(node, ["web"]),
    { codexDriver: CODEX_DRIVER_SOURCE },
    { port: nextPort },
  );

const cliOf =
  (node: TestNode): Cli =>
  async (cliArguments, input = "") => {
    const answer = await runCli(node, ["--json", ...cliArguments], input);
    if (answer.code !== 0)
      throw new Error(
        `maia ${cliArguments.slice(0, 2).join(" ")}: ${String(answer.code)}`,
      );
    return answer.stdout;
  };

/** A new Session in `projectId` titled `title`, started with a first message. */
const createIn = (cli: Cli, projectId: string) => async (title: string) =>
  cli([
    ...`session create --project ${projectId} --harness codex-cli`.split(" "),
    "--title",
    title,
    "--text",
    "Say hello.",
  ]);

/** Renames `anchor` to `title` at its current revision. */
const renameOf = (cli: Cli, anchor: string) => async (title: string) => {
  const revision = revisionOf(await cli(["session", "show", anchor]));
  return cli([
    "session",
    "rename",
    anchor,
    "--title",
    title,
    "--expected-revision",
    revision,
  ]);
};

/** Sends `text` to `anchor` as a message. */
const sendTo = (cli: Cli, anchor: string) => async (text: string) =>
  cli(["session", "turn", "send", "--session", anchor, "--prompt-stdin"], text);

/** Opens `path` of the Workspace in both pages and lets them settle. */
const openOf = (run: Run, stack: Stack) => async (path: string) => {
  const { home } = stack.seeded.web;
  await run.page?.goto(workspaceUrl(stack, home, path));
  await run.desktop.go(`/preview/w/${home}${path}`);
  await pause(SETTLE_MS);
};

/** Both phases: Sessions created and renamed on the Home, then messages on that Session. */
const phases = async (run: Run, stack: Stack) => {
  const create = createIn(run.cli, stack.seeded.web.projectId);
  const open = openOf(run, stack);
  const anchor = sessionIdOf(await create("sync-anchor"));
  await open("");
  const idle = await idleOf(run.desktop);
  await armNext(run);
  await each(OPTIONS.runs, async (index) => {
    await measure(run, { index, kind: "session" }, create);
    await measure(run, { index, kind: "rename" }, renameOf(run.cli, anchor));
  });
  await open(`/s/${anchor}`);
  await armNext(run);
  await each(OPTIONS.runs, async (index) =>
    measure(run, { index, kind: "message" }, sendTo(run.cli, anchor)),
  );
  return idle;
};

/** Picks the remote Node in the app's Node field, which shows once the Node list loads. */
const pickRemote = async (
  desktop: DesktopApp,
  until = Date.now() + 60_000,
): Promise<void> => {
  if (await desktop.pick(REMOTE_KEY)) return;
  if (Date.now() > until)
    throw new Error(
      `The app never offered the Node: ${JSON.stringify(await desktop.text())}`,
    );
  await pause(1000);
  return pickRemote(desktop, until);
};

/**
 * The remote case's Home phase: the app's Home picks the remote Node and
 * lands on one of its Workspaces, whose Project the CLI then changes.
 */
const remotePhases = async (run: Run, stack: Stack, remote: RemoteNode) => {
  await run.desktop.go(`/preview/w/${stack.seeded.web.home}`);
  await pause(SETTLE_MS);
  await pickRemote(run.desktop);
  // The pick shows the page to its own code for 10 s: let it hide again.
  await pause(2 * SETTLE_MS);
  const { path, visibility } = recordOf(await run.desktop.text());
  if (visibility !== "hidden" || typeof path !== "string")
    throw new Error(`The app's page did not hide again: ${String(visibility)}`);
  const project = Object.values(remote.seeded).find(({ home }) =>
    path.includes(home),
  );
  if (project === undefined)
    throw new Error(`The app landed on no seeded Workspace: ${path}`);
  const create = createIn(run.cli, project.projectId);
  const anchor = sessionIdOf(await create("sync-anchor"));
  const idle = await idleOf(run.desktop);
  await armNext(run);
  await each(OPTIONS.runs, async (index) => {
    await measure(run, { index, kind: "session" }, create);
    await measure(run, { index, kind: "rename" }, renameOf(run.cli, anchor));
  });
  return idle;
};

const report = async (run: Run, idle: unknown) => {
  const summary = {
    ...summaryOf(run.samples, {
      budgetMs: OPTIONS.budgetMs,
      state: OPTIONS.state,
      web: run.page !== undefined,
    }),
    idle,
  };
  console.info(JSON.stringify(summary, undefined, 2));
  if (OPTIONS.out !== "")
    await writeFile(
      OPTIONS.out,
      JSON.stringify({ samples: run.samples, summary }, undefined, 2),
    );
  if (!summary.withinBudget) process.exitCode = 1;
};

/** Signs the browser in and returns the page the run drives. */
const signedInPage = async (browser: Browser, stack: Stack) => {
  const context = await browser.newContext({ ignoreHTTPSErrors: true });
  const page = await context.newPage();
  await page.goto(signInUrl(stack, await freshCode(stack)));
  await page.waitForLoadState("networkidle");
  return page;
};

/** What the run started, each stopped on its own when the run ends. */
type Opened = {
  browser?: Browser;
  desktop?: DesktopApp;
  remote?: RemoteNode;
  stack?: Stack;
};

/** The remote case: the second Node, and the app reaching it over the stand-in `ssh`. */
const remoteRun = async (opened: Opened, stack: Stack): Promise<Run> => {
  const remote = await startRemote(stack.node);
  opened.remote = remote;
  const environment = {
    ...stack.node.environment,
    ["MAIA_DESKTOP_SYNC_SSH"]: remote.ssh,
  };
  const desktop = await launchDesktop(
    { ...stack.node, environment },
    OPTIONS.state,
    OPTIONS.binary,
  );
  opened.desktop = desktop;
  const source = await desktop.source();
  const texts = { count: 0, next: "" };
  return { cli: cliOf(remote.node), desktop, samples: [], source, texts };
};

const localRun = async (opened: Opened, stack: Stack): Promise<Run> => {
  const browser = await chromium.launch();
  opened.browser = browser;
  const desktop = await launchDesktop(
    stack.node,
    OPTIONS.state,
    OPTIONS.binary,
  );
  opened.desktop = desktop;
  const page = await signedInPage(browser, stack);
  const source = await desktop.source();
  const texts = { count: 0, next: "" };
  return { cli: cliOf(stack.node), desktop, page, samples: [], source, texts };
};

const measured = async (opened: Opened, nextPort: number) => {
  const stack = await startStack(nextPort);
  opened.stack = stack;
  if (OPTIONS.remote) {
    const run = await remoteRun(opened, stack);
    if (opened.remote === undefined) return;
    await report(run, await remotePhases(run, stack, opened.remote));
    return;
  }
  const run = await localRun(opened, stack);
  await report(run, await phases(run, stack));
};

const main = async () => {
  const nextPort = webPorts().e2e.next;
  const next = await startNext(nextPort);
  const opened: Opened = {};
  try {
    await measured(opened, nextPort);
  } finally {
    await Promise.allSettled([opened.desktop?.stop(), opened.browser?.close()]);
    await Promise.allSettled([opened.remote?.stop(), stopStack(opened.stack)]);
    next.kill("SIGTERM");
  }
};

const task = process.argv.includes("--build") ? buildDesktop : main;
await task();
