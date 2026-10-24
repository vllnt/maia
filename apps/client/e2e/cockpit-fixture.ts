import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

import type { Page } from "@playwright/test";
import { Effect } from "effect";

import {
  installLifecycleFixture,
  type LifecycleScript,
} from "./lifecycle-fixture";

/**
 * A remote Node the local Node registered. A ready one answers as its own
 * synthetic Node; `unreachable` makes the bridge refuse it with that reason.
 */
export type RemoteFixture = {
  readonly fixture?: Partial<CockpitFixture>;
  readonly host: string;
  readonly name: string;
  readonly state: "install_failed" | "ready";
  readonly unreachable?: string;
};

export type CockpitFixture = {
  readonly connections: number;
  /** Session 0 of every n-th Project failed; Session 1 of the next waits for approval. */
  readonly failEvery: number;
  /** Numbers this Node's records from here. Each Node has its own range unless two share one. */
  readonly idBase?: number;
  readonly maxConcurrent: number;
  readonly projectsPerWorkspace: number;
  readonly remotes?: readonly RemoteFixture[];
  /** Running Sessions whose turn finished: their live runtime is idle with no turn. */
  readonly restedSessions?: readonly string[];
  readonly sessionsPerProject: number;
  readonly turnsPerSession: number;
  readonly workspaces: number;
};

export const SMALL_FIXTURE: CockpitFixture = {
  connections: 2,
  failEvery: 3,
  maxConcurrent: 2,
  projectsPerWorkspace: 2,
  sessionsPerProject: 3,
  turnsPerSession: 3,
  workspaces: 3,
};

/** DF-20: 24 Workspaces, 96 Projects, 1,000 Sessions (rounded up to 1,056). */
export const SCALE_FIXTURE: CockpitFixture = {
  connections: 4,
  failEvery: 7,
  maxConcurrent: 16,
  projectsPerWorkspace: 4,
  sessionsPerProject: 11,
  turnsPerSession: 3,
  workspaces: 24,
};

/** The 2x case: 48 Workspaces, 192 Projects, 2,112 Sessions. */
export const DOUBLE_FIXTURE: CockpitFixture = {
  ...SCALE_FIXTURE,
  workspaces: 48,
};

const browser = <T>(run: () => Promise<T>) =>
  Effect.tryPromise({ catch: (error) => error, try: run });

/**
 * The operations the Desktop bridge admits, read from its Rust table, and
 * the ones it holds for the native sheet: consequential or destructive and
 * not on its exemption list.
 */
const exposedByBridge = browser(() =>
  readFile(
    new URL("../../desktop/src-tauri/src/node_methods.rs", import.meta.url),
    "utf8",
  ),
).pipe(
  Effect.map((source) => {
    const rows = [
      ...source.matchAll(
        /\("([a-z][a-z0-9.-]+)", DesktopRisk::([A-Za-z]+)\)/gu,
      ),
    ].map((match) => ({ method: match[1] ?? "", risk: match[2] ?? "" }));
    const exempt =
      /NATIVE_CONFIRMATION_EXEMPT_METHODS: \[&str; \d+\] = \[([^\]]*)\]/u.exec(
        source,
      )?.[1] ?? "";
    return {
      exposed: rows.map((row) => row.method),
      prompted: rows
        .filter(
          (row) =>
            (row.risk === "Consequential" || row.risk === "Destructive") &&
            !exempt.includes(`"${row.method}"`),
        )
        .map((row) => row.method),
    };
  }),
);

/**
 * Installs the inert synthetic Node before the exported client loads. Like
 * the bridge, it refuses any operation the bridge does not expose.
 */
export const installCockpitFixture = (
  page: Page,
  fixture: CockpitFixture,
  lifecycle?: LifecycleScript,
) =>
  Effect.gen(function* () {
    const bridge = yield* exposedByBridge;
    yield* installLifecycleFixture(page, lifecycle);
    yield* browser(() =>
      page.addInitScript(
        (config) => {
          Reflect.set(globalThis, "__COCKPIT_FIXTURE__", config);
        },
        { ...fixture, ...bridge },
      ),
    );
    const reachable = (fixture.remotes ?? []).filter(
      (remote) => remote.state === "ready" && remote.unreachable === undefined,
    );
    // One run per synthetic Node: the local one, then each reachable remote.
    yield* Effect.forEach([undefined, ...reachable], () =>
      browser(() =>
        page.addInitScript({
          path: fileURLToPath(
            new URL("cockpit-browser.fixture.js", import.meta.url),
          ),
        }),
      ),
    );
  });

export type RecordedCall = {
  readonly method: string;
  readonly parameters: Readonly<Record<string, unknown>>;
};

/** The requests one synthetic Node answered: the local one, or a remote one by name. */
export const recordedCalls = (page: Page, remote?: string) =>
  browser(() =>
    page.evaluate(
      (global) =>
        (Reflect.get(globalThis, global) as { calls: RecordedCall[] }).calls,
      remote === undefined ? "__COCKPIT__" : `__COCKPIT_REMOTE_${remote}__`,
    ),
  );
