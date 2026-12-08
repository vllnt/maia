import { join } from "node:path";

import { Effect, FileSystem, Layer, Ref, type Scope } from "effect";

import {
  encodeSelection,
  MIGRATES_REFUSAL,
  readSelection,
  type ReleaseLayout,
} from "../../../release/index.js";
import { installService, ServiceManager } from "../../../service/index.js";
import {
  fakeServiceManager,
  serviceWorld,
} from "../../../testing/user-service.js";
import { RemoteCommand } from "../../command/index.js";
import { assertNotPaused } from "../../install/index.js";
import type { UpdaterNode } from "../config.js";
import {
  crashesOnMac,
  installOnMac,
  type MacNode,
  type MacNodeAccess,
  MacNodeAccessReference,
  type MacPlatform,
  readyOnMac,
  rollBackOnMac,
  selectedOnMac,
} from "../macos/index.js";
import type { UpdateOperations } from "../run.js";

/** The version the macOS Node runs at the start. */
export { SERVICE_VERSION as MAC_FROM } from "../../../testing/user-service.js";
/** The version the channel names. */
export const MAC_TO = "0.1.0-canary.3";
/** The process the fake service manager names for every service it runs. */
const SERVICE_PID = 4242;

export type MacWorldOptions = {
  /** The Sessions a drain with a busy restart finds busy and cuts. */
  readonly busy?: number;
  /**
   * The step that fails: `release install`, the launchd stop, `release
   * update` before it changes the selection (a busy install lock) or after
   * (an unfinished update), or `release use`.
   */
  readonly fail?: "install" | "stop" | "update" | "updateAfterSwitch" | "use";
  /**
   * `release update` refuses, as it does for a release that migrates the
   * profile's data: its preview and its `--yes` (`always`), or its `--yes`
   * alone after the preview passed (`confirmed`).
   */
  readonly refuseUpdate?: "always" | "confirmed";
  /** The version whose Node never answers ready. */
  readonly unready?: string;
};

/** What a test reads after a run: the commands and launchd changes in order, and the Node's unclean starts in epoch milliseconds, which a test may add to. */
type MacRecord = { readonly steps: string[]; readonly unclean: number[] };

/** The home's selection file on the test's file system. */
const selectionOf = (layout: ReleaseLayout) => {
  const read = Effect.orDie(readSelection(layout));
  const change = (
    to: (selection: { current: string; previous?: string }) => {
      current: string;
      previous?: string;
    },
  ) =>
    Effect.gen(function* () {
      const selection = yield* read;
      if (selection === undefined) return;
      const fileSystem = yield* FileSystem.FileSystem;
      yield* fileSystem.writeFileString(
        layout.pointer,
        encodeSelection({ ...selection, ...to(selection) }),
      );
    }).pipe(Effect.orDie);
  return { change, read };
};

const answer = (exitCode: number, stderr = "") =>
  Effect.succeed({ exitCode, stderr, stdout: "" });

const refusal = (exitCode: number, message: string) =>
  answer(exitCode, JSON.stringify({ error: { message }, ok: false }));

/** Whether a release refuses as migrating: a `release use --dry-run` preview, or `release update --yes` when `preview` is false. */
const refusesUpdate = (options: MacWorldOptions, preview: boolean) =>
  options.refuseUpdate === "always" ||
  (options.refuseUpdate === "confirmed" && !preview);

const migrating = (version: string) =>
  refusal(
    69,
    `Profile default is migrates for ${version}: ${MIGRATES_REFUSAL}. Nothing was changed.`,
  );

/** `release update <version> --yes` as the real command answers it, or as `options` makes it fail. */
const playUpdate = (
  selection: ReturnType<typeof selectionOf>,
  options: MacWorldOptions,
  version: string,
) => {
  const select = selection.change(({ current }) => ({
    current: version,
    previous: current,
  }));
  if (refusesUpdate(options, false)) return migrating(version);
  if (options.fail === "update") {
    return refusal(75, "Another release command holds the install lock.");
  }
  if (options.fail === "updateAfterSwitch") {
    return select.pipe(
      Effect.andThen(
        refusal(
          70,
          `The record could not be written. Update u1 to ${version} is unfinished; run the same command again to finish it.`,
        ),
      ),
    );
  }
  return select.pipe(Effect.andThen(answer(0)));
};

/** What `maia-node release <words>` does to the home's selection, as the real command would. */
const playRelease = (
  selection: ReturnType<typeof selectionOf>,
  options: MacWorldOptions,
  words: readonly string[],
) => {
  const [verb, version] = words;
  if (verb === "install" && options.fail === "install") {
    return refusal(70, "The download of the release failed.");
  }
  if (verb === "update" && version !== undefined) {
    return playUpdate(selection, options, version);
  }
  if (verb === "use" && words.includes("--dry-run")) {
    return refusesUpdate(options, true) ? migrating(version ?? "") : answer(0);
  }
  if (verb === "use" && options.fail === "use") {
    return refusal(70, "The launcher could not be replaced.");
  }
  if (verb === "use") {
    return selection
      .change(({ current, previous }) => ({
        current: previous ?? current,
        previous: current,
      }))
      .pipe(Effect.andThen(answer(0)));
  }
  return answer(0);
};

/** A shell that records each `maia-node release` command and plays it on the home. */
const fakeLauncher = (
  play: (
    words: readonly string[],
  ) => Effect.Effect<{ exitCode: number; stderr: string; stdout: string }>,
  steps: string[],
) =>
  RemoteCommand.of({
    run: (script) => {
      const words = [...script.matchAll(/'([^']*)'/gu)].map(
        ([, word]) => word ?? "",
      );
      const at = words.findIndex((word) => word.endsWith("/maia-node"));
      const asked = words.slice(at + 2, -1);
      steps.push(`maia-node release ${asked.join(" ")}`);
      return play(asked);
    },
    spawn: () => Effect.die(new Error("The test opens no bridge.")),
    target: "--local",
  });

/** A Node that answers ready on the version its home selects, unless that is `unready`. */
const fakeAccess = (
  version: Effect.Effect<string>,
  options: MacWorldOptions,
  record: MacRecord,
): MacNodeAccess => ({
  drain: (_node, _temporary, { busyRestart }) =>
    Effect.gen(function* () {
      record.steps.push(
        busyRestart === undefined ? "drain" : "drain busy-restart",
      );
      if (busyRestart !== undefined) {
        yield* Ref.set(busyRestart.cut, options.busy ?? 0);
      }
    }),
  hello: () =>
    Effect.map(version, (current) => ({
      status: {
        instanceId: `instance-${current}`,
        lifecycle: current === options.unready ? "starting" : "ready",
        pid: SERVICE_PID,
      },
      version: current,
    })),
  uncleanStarts: () => Effect.succeed([...record.unclean]),
});

/** The fake service manager, recording in `steps` each change a run asks of it; `failStop` fails each stop. */
const recordingManager = (
  inner: ServiceManager["Service"],
  steps: string[],
  failStop: boolean,
): ServiceManager["Service"] =>
  ServiceManager.of({
    run: (arguments_) => {
      if (arguments_[0] !== "print")
        steps.push(`launchctl ${arguments_.join(" ")}`);
      return failStop && arguments_[0] === "bootout"
        ? answer(5, "Boot-out failed: 5: Input/output error")
        : inner.run(arguments_);
    },
    temporaryDirectory: inner.temporaryDirectory,
  });

/** The updater's operations on this machine, as `liveOperations` wires them on macOS. */
const macOperations =
  (
    node: MacNode,
    onMac: <TValue, TError>(
      effect: Effect.Effect<TValue, TError, MacPlatform>,
    ) => Effect.Effect<TValue, TError, FileSystem.FileSystem>,
  ) =>
  (pauseFile: string): UpdateOperations<FileSystem.FileSystem> => ({
    assertNotPaused: assertNotPaused(pauseFile),
    crashes: () => onMac(crashesOnMac(node)),
    install: (_node, release) => onMac(installOnMac(node, release)),
    installedVersion: () => onMac(selectedOnMac(node)),
    ready: (_node, version) => onMac(readyOnMac(node, version)),
    resolve: () => Effect.succeed(MAC_TO),
    rollBackCrashed: () => onMac(rollBackOnMac(node)),
    stage: () => Effect.succeed(join(node.layout.root, "staged.json")),
  });

/** A Maia home with its launchd service installed and loaded in a fake service manager. */
const installedHome = Effect.gen(function* () {
  const { request } = yield* serviceWorld();
  const manager = fakeServiceManager();
  yield* Effect.orDie(Effect.provide(installService(request), manager.layer));
  const inner = yield* Effect.provide(
    Effect.service(ServiceManager),
    manager.layer,
  );
  const { layout, profile, uid, userHome } = request;
  return { inner, node: { layout, profile, uid, userHome } satisfies MacNode };
});

type MacMachine = {
  readonly fileSystem: FileSystem.FileSystem;
  readonly inner: ServiceManager["Service"];
  readonly node: MacNode;
};

/** Gives an effect the fake ports of the machine: its shell, its service manager and its Node. */
const fakeMac = (
  machine: MacMachine,
  options: MacWorldOptions,
  record: MacRecord,
) => {
  const onDisk = Effect.provideService(
    FileSystem.FileSystem,
    machine.fileSystem,
  );
  const selection = selectionOf(machine.node.layout);
  const play = (words: readonly string[]) =>
    onDisk(playRelease(selection, options, words));
  const ports = Layer.mergeAll(
    Layer.succeed(
      ServiceManager,
      recordingManager(machine.inner, record.steps, options.fail === "stop"),
    ),
    Layer.succeed(RemoteCommand, fakeLauncher(play, record.steps)),
  );
  const selected = onDisk(
    Effect.map(selection.read, (found) => found?.current ?? ""),
  );
  const access = fakeAccess(selected, options, record);
  return <TValue, TError>(effect: Effect.Effect<TValue, TError, MacPlatform>) =>
    effect.pipe(
      Effect.provide(ports),
      Effect.provideService(MacNodeAccessReference, access),
    );
};

/**
 * A macOS machine in a temporary folder: a Maia home that selects
 * `MAC_FROM` for the default profile, its launchd service installed and
 * loaded in a fake service manager, and a fake shell that plays the home's
 * `maia-node release` commands on the selection file. `steps` lists every
 * command and every change asked of launchd, in order; nothing runs on the
 * machine itself.
 */
export const macWorld = (options: MacWorldOptions = {}) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const { inner, node } = yield* installedHome;
    const record: MacRecord = { steps: [], unclean: [] };
    const onMac = fakeMac({ fileSystem, inner, node }, options, record);
    return {
      node,
      onMac,
      /** The updater's operations on this machine, with `pauseFile` its kill switch. */
      operations: macOperations(node, onMac),
      steps: record.steps,
      /** The Node's unclean starts in epoch milliseconds; a test adds the crashes it plays. */
      unclean: record.unclean,
      updaterNode: {
        local: true,
        name: "mac",
        profile: node.profile,
        root: node.layout.root,
      } satisfies UpdaterNode,
    };
  }) satisfies Effect.Effect<
    unknown,
    never,
    FileSystem.FileSystem | Scope.Scope
  >;
