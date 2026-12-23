import { readFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";

import { Duration, Effect } from "effect";

import {
  RemoteInstallError,
  type RemoteInstallErrorCode,
} from "../../install/index.js";
import { platformLayer } from "../../testing/host.js";
import type { UpdaterConfig, UpdaterNode } from "../config/index.js";
import { runUpdate, type UpdateOperations } from "../run/index.js";
import { stateKey } from "../state/index.js";

export const MINUTE = 60_000;
export const TARGET = "1.0.0-canary.9";
export const OLD = "1.0.0-canary.8";
export const NEXT = "1.0.0-canary.10";

/** The folder of the running test: the test file creates it before each test and removes it after. */
export const scratch = { directory: "" };

/** The path of a file in the running test's folder. */
export const scratchPath = (name: string): string =>
  join(scratch.directory, name);

const failure = (code: RemoteInstallErrorCode, remedy?: string) =>
  new RemoteInstallError({
    code,
    message: `fake ${code}`,
    ...(remedy === undefined ? {} : { remedy }),
  });

export type Fake = {
  /** The Sessions that keep the Node busy; a test sets it to 0 to let the Node go idle. */
  readonly busy: { sessions: number };
  readonly calls: string[];
  /** The epoch seconds of the crashes the host recorded; a test appends to it. */
  readonly crashes: number[];
  /** The idle wait, in milliseconds, that each install carried. */
  readonly idleWaits: number[];
  /** The version each Node reports; an install moves it to the target. */
  readonly installed: Map<string, string | undefined>;
  /** The process each Node answers with; change one to simulate a restart. */
  readonly instances: Map<string, string>;
  readonly operations: UpdateOperations;
  /** Whether each install restarted the Node while busy, in order. */
  readonly restarts: boolean[];
};

export type Faults = {
  /** The Sessions that keep the Node busy: an install defers `busy` unless it restarts the Node anyway, then reports them. */
  readonly busy?: number;
  readonly crashesFail?: boolean;
  readonly installFails?: Readonly<Record<string, RemoteInstallErrorCode>>;
  /** An install that fails with this remedy, as a rollback that could not run does. */
  readonly installRemedy?: string;
  readonly notReady?: string;
  readonly paused?: boolean;
  readonly probeFails?: string;
  /** What a rollback that restored the database reports; absent when it left it alone. */
  readonly restore?: string;
  readonly rollbackFails?: boolean;
  readonly stageFails?: boolean;
};

/** The state file's text right now. */
export const savedState = (): string => {
  try {
    return readFileSync(scratchPath("state.json"), "utf8");
  } catch {
    return "none";
  }
};

/** The state a fake host records and answers from, which every operation shares. */
type Host = Omit<Fake, "operations">;

const hostOf = (
  versions: Readonly<Record<string, string | undefined>>,
  faults: Faults,
): Host => ({
  busy: { sessions: faults.busy ?? 0 },
  calls: [],
  crashes: [],
  idleWaits: [],
  installed: new Map(Object.entries(versions)),
  instances: new Map(
    Object.keys(versions).map((name) => [name, "instance-100"]),
  ),
  restarts: [],
});

const readOperations = (
  host: Host,
  faults: Faults,
): Pick<UpdateOperations, "crashes" | "installedVersion" | "ready"> => ({
  crashes: (node) => {
    host.calls.push(`crashes ${node.name}`);
    return faults.crashesFail
      ? Effect.fail(failure("probe_failed"))
      : Effect.succeed([...host.crashes]);
  },
  installedVersion: (node) => {
    host.calls.push(`probe ${node.name}`);
    return faults.probeFails === node.name
      ? Effect.fail(failure("probe_failed"))
      : Effect.succeed(host.installed.get(node.name));
  },
  ready: (node) => {
    host.calls.push(`ready ${node.name}`);
    return faults.notReady === node.name
      ? Effect.fail(failure("not_ready"))
      : Effect.succeed({ instanceId: host.instances.get(node.name) ?? "none" });
  },
});

const installOperation =
  (host: Host, faults: Faults, target: string): UpdateOperations["install"] =>
  (node, { idleWait, restartBusy, version }) => {
    host.calls.push(`install ${node.name} ${version}`);
    host.calls.push(`state ${savedState()}`);
    host.idleWaits.push(Duration.toMillis(idleWait));
    host.restarts.push(restartBusy);
    const code = faults.installFails?.[node.name];
    if (code !== undefined)
      return Effect.fail(failure(code, faults.installRemedy));
    if (host.busy.sessions > 0 && !restartBusy)
      return Effect.fail(failure("busy"));
    host.installed.set(node.name, target);
    host.instances.set(node.name, "instance-200");
    return Effect.succeed({
      instanceId: "instance-200",
      ...(host.busy.sessions > 0 ? { busySessions: host.busy.sessions } : {}),
    });
  };

const rollBackOperation =
  (
    host: Host,
    faults: Faults,
    target: string,
  ): UpdateOperations["rollBackCrashed"] =>
  (node) => {
    host.calls.push(`rollback ${node.name}`);
    if (faults.rollbackFails) return Effect.fail(failure("not_ready"));
    host.installed.set(node.name, OLD);
    return Effect.succeed({
      from: `${target}-aaaaaaaaaaaa`,
      ...(faults.restore === undefined ? {} : { restore: faults.restore }),
      to: `${OLD}-bbbbbbbbbbbb`,
    });
  };

const stageOperation =
  (host: Host, faults: Faults): UpdateOperations["stage"] =>
  (version) =>
    Effect.suspend(() => {
      host.calls.push(`stage ${version}`);
      return faults.stageFails
        ? Effect.fail(failure("artifacts_invalid"))
        : Effect.succeed("/staged/maia-node.release.json");
    });

export const fake = (
  versions: Readonly<Record<string, string | undefined>>,
  faults: Faults = {},
  target = TARGET,
): Fake => {
  const host = hostOf(versions, faults);
  const operations: UpdateOperations = {
    ...readOperations(host, faults),
    assertNotPaused: faults.paused
      ? Effect.fail(failure("paused"))
      : Effect.void,
    install: installOperation(host, faults, target),
    resolve: () => {
      host.calls.push("resolve");
      return Effect.succeed(target);
    },
    rollBackCrashed: rollBackOperation(host, faults, target),
    stage: stageOperation(host, faults),
  };
  return { ...host, operations };
};

export const node = (name: string): UpdaterNode => ({ local: true, name });
export const KEY_A = stateKey(node("a"));
export const repair = (text: string) => ({ repair: { text } });
export const config = (...names: readonly string[]): UpdaterConfig => ({
  nodes: names.map(node),
  soakMinutes: 60,
});

export const tick = (operations: UpdateOperations, names: readonly string[]) =>
  runUpdate({
    config: config(...names),
    operations,
    stateFile: scratchPath("state.json"),
  }).pipe(Effect.provide(platformLayer));

export const outcomes = (report: {
  readonly nodes: readonly {
    readonly name: string;
    readonly outcome: string;
  }[];
}) => report.nodes.map(({ name, outcome }) => `${name}:${outcome}`);

export const tickOn = (
  nodes: UpdaterConfig["nodes"],
  operations: UpdateOperations,
) =>
  runUpdate({
    config: { nodes, soakMinutes: 60 },
    operations,
    stateFile: scratchPath("state.json"),
  }).pipe(Effect.provide(platformLayer));
/**
 * Writes the state file for its owner alone, as the updater does, so no
 * suite depends on the umask of the host: a run refuses a file that others
 * can write.
 */
export const seedState = (state: unknown) =>
  Effect.promise(() =>
    writeFile(scratchPath("state.json"), JSON.stringify(state), {
      mode: 0o600,
    }),
  );

export const seedRepair = (node: UpdaterNode) =>
  seedState({ nodes: { [stateKey(node)]: repair("fix it") } });

export const setPolicy = (text: string) =>
  Effect.promise(() => writeFile(scratchPath("update-policy"), text));
