import { dirname, join } from "node:path";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { layer } from "@effect/vitest";
import {
  MAIA_PROTOCOL_VERSION,
  NODE_API_CONNECTION_DESCRIPTOR_VERSION,
  NODE_API_OBSERVATION_PATH,
  NODE_API_OPERATION_PATH,
  NODE_API_SCHEMA_VERSION,
  nodeApiConnectionDescriptorSchema,
} from "@maiaos/protocol";
import { resolveLocalNodeProfileLocation } from "@maiaos/protocol/node-profile";
import { Effect, Fiber, FileSystem, Layer, Option } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect } from "vitest";

import { locateVendorCli } from "../connection/index.js";
import { programPath } from "../release/index.js";
import { readUpdaterConfig } from "../remote/update/index.js";
import {
  fakeServiceManager as fakeManager,
  SERVICE_LABEL as LABEL,
  SERVICE_PROFILE as PROFILE,
  SERVICE_TEMPORARY as TEMPORARY,
  SERVICE_VERSION as VERSION,
  type ServiceWorld as World,
  serviceWorld as world,
  writeTool,
} from "../testing/commands/index.js";

import { MANAGED_COMMENT } from "./definition.js";
import { ServiceError } from "./error.js";
import { ServiceManager } from "./manager.js";
import {
  installService,
  removeService,
  restartService,
  type ServiceRequest,
  showService,
  stopService,
} from "./service.js";

/**
 * Joins a fiber while it waits on the test clock: the clock moves a second at
 * a time, with a real millisecond between, because the work before each wait
 * reads and writes real files and one jump could land before the wait starts.
 */
const joinMovingTime = <TValue, TError>(fiber: Fiber.Fiber<TValue, TError>) =>
  TestClock.adjust("1 second").pipe(
    Effect.andThen(TestClock.withLive(Effect.sleep("1 millis"))),
    Effect.repeat({ until: () => fiber.pollUnsafe() !== undefined }),
    Effect.andThen(Fiber.join(fiber)),
  );

const definitionPathOf = ({ request }: World) =>
  join(request.userHome, "Library/LaunchAgents", `${LABEL}.plist`);

const UPDATER_LABEL = "dev.maia.update.default";

const updaterPathOf = ({ request }: World) =>
  join(request.userHome, "Library/LaunchAgents", `${UPDATER_LABEL}.plist`);

const logPathOf = ({ request }: World) =>
  join(request.userHome, "Library/Logs/Maia/node-default.log");

const launcherOf = ({ request }: World) =>
  join(request.layout.binDirectory, "maia-node");

/** Where the official installer puts a vendor CLI: a folder no service manager's PATH lists. */
const localBinOf = ({ request }: World) =>
  join(request.userHome, ".local", "bin");

/** The directories the world's definition pins after the vendor CLIs': the interpreter's, then the system's. */
const pathTailOf = ({ base }: World) =>
  `${join(base, "runtime")}:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin`;

/**
 * The PATH a service manager gives a service that sets none, with each entry
 * under the world, so the lookup reads no directory of this machine.
 */
const managerPathOf = ({ base }: World) =>
  ["/usr/bin", "/bin", "/usr/sbin", "/sbin"]
    .map((directory) => join(base, "root", directory))
    .join(":");

/** A per-user temporary directory a test can write, for the cases that publish a descriptor. */
const writableTemporaryOf = ({ base }: World) => join(base, "T");

/** Where a Node of the world's user and profile publishes its descriptor, under the directory the system names. */
const locationOf = ({ request }: World, temporaryDirectory = TEMPORARY) =>
  resolveLocalNodeProfileLocation({
    effectiveUserIdentity: String(request.uid),
    platform: "darwin",
    profile: request.profile,
    systemTemporaryDirectory: temporaryDirectory,
  });

const descriptorPathOf = (made: World, temporaryDirectory?: string) =>
  locationOf(made, temporaryDirectory).connectionDescriptorPath;

const publishedPathOf = (made: World) =>
  descriptorPathOf(made, writableTemporaryOf(made));

/** The manager's answer for the temporary directory, for a stub that answers the rest its own way. */
const temporaryAnswer = Effect.succeed({
  exitCode: 0,
  stderr: "",
  stdout: `${TEMPORARY}/\n`,
});

/** A descriptor as the `--desktop` composition writes it for the world's profile. */
const descriptorOf = (made: World) =>
  nodeApiConnectionDescriptorSchema.parse({
    credentialPath: locationOf(made, writableTemporaryOf(made)).credentialPath,
    descriptorVersion: NODE_API_CONNECTION_DESCRIPTOR_VERSION,
    endpoint: {
      observationPath: NODE_API_OBSERVATION_PATH,
      operationPath: NODE_API_OPERATION_PATH,
      origin: "http://127.0.0.1:43123",
      transport: "http-websocket",
    },
    instanceId: "instance_service_test",
    kind: "maia.node-api.connection",
    lifecycle: "ready",
    lifecycleOwner: "desktop",
    pid: process.pid,
    profile: made.request.profile,
    protocolVersion: MAIA_PROTOCOL_VERSION,
    schemaVersion: NODE_API_SCHEMA_VERSION,
    startedAt: "2026-01-01T00:00:00.000Z",
  });

/** Writes a descriptor where the world's Node publishes it, and returns the manager that names that folder. */
const publish = (made: World, content: string) =>
  FileSystem.FileSystem.use((fileSystem) =>
    fileSystem
      .makeDirectory(dirname(publishedPathOf(made)), { recursive: true })
      .pipe(
        Effect.andThen(
          fileSystem.writeFileString(publishedPathOf(made), content),
        ),
        Effect.as(
          fakeManager({ temporaryDirectory: writableTemporaryOf(made) }),
        ),
      ),
  );

/** The PATH an install of this request would pin. */
const pinnedPathFor = (request: ServiceRequest) =>
  installService(request).pipe(
    Effect.provide(fakeManager().layer),
    Effect.map((result) => result.plan.pinnedPath),
  );

/** One refused install: what the machine holds first, what the system answers and what the person asks. */
type Refusal = {
  readonly arrange?: (
    fileSystem: FileSystem.FileSystem,
    made: World,
  ) => Effect.Effect<unknown, unknown>;
  readonly ask?: (made: World) => Partial<ServiceRequest>;
  readonly system?: Parameters<typeof fakeManager>[0];
};

const modeOf = (path: string) =>
  FileSystem.FileSystem.use((fileSystem) => fileSystem.stat(path)).pipe(
    Effect.map((info) => info.mode & 0o777),
  );

const existing = (path: string) =>
  FileSystem.FileSystem.use((fileSystem) => fileSystem.exists(path));

const reasonOf = <TSuccess, TServices>(
  effect: Effect.Effect<TSuccess, { readonly reason: string }, TServices>,
) =>
  effect.pipe(
    Effect.flip,
    Effect.map(({ reason }) => reason),
  );

/** The profile's Node as the updater names it to the service code. */
const nodeOf = ({ request }: World) => ({
  layout: request.layout,
  profile: request.profile,
  uid: request.uid,
  userHome: request.userHome,
});

layer(NodeFileSystem.layer)("the per-user service of a profile", (it) => {
  const refused = (
    name: string,
    expected: string,
    { arrange = () => Effect.void, ask = () => ({}), system }: Refusal,
  ) => {
    it.effect(`${name}: ${expected}`, () =>
      Effect.gen(function* () {
        const manager = fakeManager(system);
        const made = yield* world();
        yield* arrange(yield* FileSystem.FileSystem, made);
        const before = yield* existing(definitionPathOf(made));
        expect(
          yield* reasonOf(
            installService({ ...made.request, ...ask(made) }).pipe(
              Effect.provide(manager.layer),
            ),
          ),
        ).toBe(expected);
        expect(manager.writes()).toEqual([]);
        expect(yield* existing(definitionPathOf(made))).toBe(before);
      }),
    );
  };

  describe("install", () => {
    it.effect(
      "previews without writing a file or asking the manager for a change",
      () =>
        Effect.gen(function* () {
          const manager = fakeManager();
          const made = yield* world({ confirmation: { kind: "none" } });
          const { applied, plan } = yield* installService(made.request).pipe(
            Effect.provide(manager.layer),
          );
          expect(applied).toBe(false);
          expect(plan).toMatchObject({
            actions: ["write", "load"],
            definitionPath: definitionPathOf(made),
            executable: join(made.request.layout.binDirectory, "maia-node"),
            label: LABEL,
            logPath: logPathOf(made),
            operation: "install",
            profile: PROFILE,
          });
          expect(plan.digest).toMatch(/^[0-9a-f]{64}$/u);
          expect(plan.definition).toContain(MANAGED_COMMENT);
          expect(manager.writes()).toEqual([]);
          expect(yield* existing(join(made.request.userHome, "Library"))).toBe(
            false,
          );
        }),
    );

    it.effect(
      "writes a private definition and log, then loads the service in the user's own domain",
      () =>
        Effect.gen(function* () {
          const manager = fakeManager();
          const made = yield* world();
          const fileSystem = yield* FileSystem.FileSystem;
          const { applied, plan } = yield* installService(made.request).pipe(
            Effect.provide(manager.layer),
          );
          expect(applied).toBe(true);
          expect(yield* fileSystem.readFileString(definitionPathOf(made))).toBe(
            plan.definition,
          );
          expect(yield* modeOf(definitionPathOf(made))).toBe(0o600);
          expect(yield* modeOf(logPathOf(made))).toBe(0o600);
          expect(yield* modeOf(dirname(logPathOf(made)))).toBe(0o700);
          expect(manager.writes()).toEqual([
            ["enable", `gui/501/${LABEL}`],
            ["bootstrap", "gui/501", definitionPathOf(made)],
          ]);
          expect(manager.calls.flat().join(" ")).not.toMatch(/system|sudo/u);
        }),
    );

    it.effect(
      "pins a PATH of the directory of each vendor CLI the Node's lookup finds, and names the one it does not find",
      () =>
        Effect.gen(function* () {
          const made = yield* world({ confirmation: { kind: "none" } });
          const { plan } = yield* installService(made.request).pipe(
            Effect.provide(fakeManager().layer),
          );
          expect(plan.executors).toEqual([
            { directory: made.toolDirectory, name: "codex" },
            { name: "claude" },
          ]);
          expect(plan.pinnedPath).toBe(
            `${made.request.layout.binDirectory}:${made.toolDirectory}:${pathTailOf(made)}`,
          );
          expect(plan.definition).toContain(
            `<key>PATH</key>\n    <string>${plan.pinnedPath ?? ""}</string>`,
          );
        }),
    );

    it.effect(
      "lists the pinned directories in the order the shell resolves them, the ones off its PATH last",
      () =>
        Effect.gen(function* () {
          const made = yield* world({ confirmation: { kind: "none" } });
          const early = join(made.base, "early");
          yield* writeTool(early, "claude");
          const searchPath = `${early}:${made.request.searchPath}`;
          expect(yield* pinnedPathFor({ ...made.request, searchPath })).toBe(
            `${made.request.layout.binDirectory}:${early}:${made.toolDirectory}:${pathTailOf(made)}`,
          );
          yield* writeTool(localBinOf(made), "claude");
          expect(yield* pinnedPathFor(made.request)).toBe(
            `${made.request.layout.binDirectory}:${made.toolDirectory}:${localBinOf(made)}:${pathTailOf(made)}`,
          );
        }),
    );

    it.effect(
      "gives the Node a PATH on which its own lookup resolves each detected CLI; the manager's default resolves none",
      () =>
        Effect.gen(function* () {
          const made = yield* world({ confirmation: { kind: "none" } });
          yield* writeTool(localBinOf(made), "claude");
          const { plan } = yield* installService(made.request).pipe(
            Effect.provide(fakeManager().layer),
          );
          const lookup = (path: string, name: "claude" | "codex") =>
            locateVendorCli(
              { home: made.request.userHome, path, systemDirectories: [] },
              name,
            ).pipe(Effect.map(Option.getOrUndefined));
          const pinned = plan.pinnedPath ?? "";
          expect(yield* lookup(pinned, "codex")).toEqual({
            onNodePath: true,
            path: join(made.toolDirectory, "codex"),
          });
          expect(yield* lookup(pinned, "claude")).toEqual({
            onNodePath: true,
            path: join(localBinOf(made), "claude"),
          });
          expect(yield* lookup(managerPathOf(made), "claude")).toEqual({
            onNodePath: false,
            path: join(localBinOf(made), "claude"),
          });
          expect(yield* lookup(managerPathOf(made), "codex")).toBeUndefined();
        }),
    );

    it.effect(
      "pins the temporary directory the system names, not the shell's, so the Node publishes the descriptor show reads",
      () =>
        Effect.gen(function* () {
          const manager = fakeManager();
          const shell = "/tmp/shell-own";
          const made = yield* world({
            confirmation: { kind: "none" },
            temporaryDirectory: shell,
          });
          const { plan } = yield* installService(made.request).pipe(
            Effect.provide(manager.layer),
          );
          const { descriptor } = yield* showService(made.request).pipe(
            Effect.provide(manager.layer),
          );
          expect(plan).toMatchObject({
            shellTemporaryDirectory: shell,
            temporaryDirectory: TEMPORARY,
          });
          expect(plan.definition).toContain(
            `<key>TMPDIR</key>\n    <string>${TEMPORARY}</string>`,
          );
          expect(plan.definition).not.toContain(shell);
          expect(descriptor.path).toBe(descriptorPathOf(made));
          expect(descriptor.path.startsWith(`${TEMPORARY}/maia-501/`)).toBe(
            true,
          );
        }),
    );

    it.effect(
      "says nothing of the shell's temporary directory when it is the system's",
      () =>
        Effect.gen(function* () {
          const made = yield* world({ confirmation: { kind: "none" } });
          const { plan } = yield* installService(made.request).pipe(
            Effect.provide(fakeManager().layer),
          );
          expect(plan.temporaryDirectory).toBe(TEMPORARY);
          expect("shellTemporaryDirectory" in plan).toBe(false);
        }),
    );

    it.effect(
      "replaces the definition it wrote when a vendor CLI appears, after the manager lets go of the old one",
      () =>
        Effect.gen(function* () {
          const manager = fakeManager();
          const made = yield* world();
          const fileSystem = yield* FileSystem.FileSystem;
          const install = installService(made.request).pipe(
            Effect.provide(manager.layer),
          );
          const first = yield* install;
          yield* writeTool(localBinOf(made), "claude");
          const second = yield* install;
          expect(second.applied).toBe(true);
          expect(second.plan.actions).toEqual(["unload", "write", "load"]);
          expect(second.plan.digest).not.toBe(first.plan.digest);
          expect("notice" in first.plan).toBe(false);
          expect(second.plan.notice).toMatch(
            /^Applying restarts the Node: a turn .* is cut off and its result is unknown\. When the Node next starts that turn continues as the same turn, with a note to its agent, before any message queued behind it, unless a Run dispatched the turn .*\. The Session waits for a person when the turn was steered or someone asked to interrupt or cancel it, a message sent behind it was cancelled or rejected, the Session changed after the cut, .* answer that the Node cancelled, the Session is past its hourly resume cap, or the Node refuses the resume\. In each case the turn ends as cut, and a message queued behind it still runs as written\.$/u,
          );
          expect(second.plan.replaces).toMatch(/^[0-9a-f]{64}$/u);
          expect(second.plan.pinnedPath).toContain(`:${localBinOf(made)}:`);
          expect(yield* fileSystem.readFileString(definitionPathOf(made))).toBe(
            second.plan.definition,
          );
          expect(manager.writes().slice(2)).toEqual([
            ["bootout", `gui/501/${LABEL}`],
            ["enable", `gui/501/${LABEL}`],
            ["bootstrap", "gui/501", definitionPathOf(made)],
          ]);
          expect((yield* install).plan.actions).toEqual([]);
        }),
    );

    it.effect("changes nothing on a second run", () =>
      Effect.gen(function* () {
        const manager = fakeManager();
        const made = yield* world();
        const install = installService(made.request).pipe(
          Effect.provide(manager.layer),
        );
        const first = yield* install;
        const writes = manager.writes().length;
        const second = yield* install;
        expect(second).toEqual({
          applied: false,
          plan: { ...first.plan, actions: [], digest: second.plan.digest },
        });
        expect(manager.writes()).toHaveLength(writes);
      }),
    );

    it.effect(
      "loads again, without rewriting, a definition the manager no longer holds",
      () =>
        Effect.gen(function* () {
          const manager = fakeManager();
          const made = yield* world();
          const install = installService(made.request).pipe(
            Effect.provide(manager.layer),
          );
          yield* install;
          manager.loaded.clear();
          const { applied, plan } = yield* install;
          expect(applied).toBe(true);
          expect(plan.actions).toEqual(["load"]);
        }),
    );

    it.effect("replaces a loaded service whose definition is gone", () =>
      Effect.gen(function* () {
        const manager = fakeManager();
        manager.loaded.add(LABEL);
        const made = yield* world();
        const { plan } = yield* installService(made.request).pipe(
          Effect.provide(manager.layer),
        );
        expect(plan.actions).toEqual(["unload", "write", "load"]);
        expect(manager.loaded.has(LABEL)).toBe(true);
      }),
    );

    it.effect("applies the previewed digest and refuses another one", () =>
      Effect.gen(function* () {
        const manager = fakeManager();
        const made = yield* world({ confirmation: { kind: "none" } });
        const run = (request: ServiceRequest) =>
          installService(request).pipe(Effect.provide(manager.layer));
        const { plan } = yield* run(made.request);
        const stale = { digest: "0".repeat(64), kind: "digest" } as const;
        expect(
          yield* reasonOf(run({ ...made.request, confirmation: stale })),
        ).toBe("plan_changed");
        expect(manager.writes()).toEqual([]);
        const confirmation = { digest: plan.digest, kind: "digest" } as const;
        const { applied } = yield* run({ ...made.request, confirmation });
        expect(applied).toBe(true);
      }),
    );

    it.effect(
      "keeps the definition when the manager refuses it, so a second run only loads",
      () =>
        Effect.gen(function* () {
          const made = yield* world();
          const failure = yield* installService(made.request).pipe(
            Effect.provide(fakeManager({ refuseLoad: true }).layer),
            Effect.flip,
          );
          expect(failure).toMatchObject({ reason: "manager_failed" });
          expect(failure.message).toContain("exit 5");
          const { plan } = yield* installService(made.request).pipe(
            Effect.provide(fakeManager().layer),
          );
          expect(plan.actions).toEqual(["load"]);
        }),
    );

    it.effect(
      "says how to repair a replace whose load the manager refuses, and a second run loads",
      () =>
        Effect.gen(function* () {
          const made = yield* world();
          yield* installService(made.request).pipe(
            Effect.provide(fakeManager().layer),
          );
          yield* writeTool(localBinOf(made), "claude");
          const refusing = fakeManager({ refuseLoad: true });
          refusing.loaded.add(LABEL);
          const failure = yield* installService(made.request).pipe(
            Effect.provide(refusing.layer),
            Effect.flip,
          );
          expect(failure.reason).toBe("manager_failed");
          expect(failure.message).toContain(
            "the Node may not be running: check with 'maia-node service show', then run the same 'maia-node service install' again to load it.",
          );
          expect(refusing.loaded.has(LABEL)).toBe(false);
          const repaired = fakeManager();
          const { applied, plan } = yield* installService(made.request).pipe(
            Effect.provide(repaired.layer),
          );
          expect(applied).toBe(true);
          expect(plan.actions).toEqual(["load"]);
          expect(repaired.loaded.has(LABEL)).toBe(true);
        }),
    );

    it.effect(
      "says what it replaces when the definition holds other text, and binds the confirmation to that text",
      () =>
        Effect.gen(function* () {
          const manager = fakeManager();
          const made = yield* world({ confirmation: { kind: "none" } });
          const fileSystem = yield* FileSystem.FileSystem;
          const path = definitionPathOf(made);
          const run = (request: ServiceRequest) =>
            installService(request).pipe(Effect.provide(manager.layer));
          const edit = (text: string) =>
            fileSystem.writeFileString(path, `${MANAGED_COMMENT}\n${text}\n`);
          const first = yield* run(made.request);
          expect("replaces" in first.plan).toBe(false);
          yield* fileSystem.makeDirectory(dirname(path), { recursive: true });
          yield* edit("edited by hand");
          const { plan } = yield* run(made.request);
          expect(plan.actions).toEqual(["write", "load"]);
          expect(plan.replaces).toMatch(/^[0-9a-f]{64}$/u);
          expect(plan.digest).not.toBe(first.plan.digest);
          const confirmed: ServiceRequest = {
            ...made.request,
            confirmation: { digest: plan.digest, kind: "digest" },
          };
          yield* edit("edited again");
          expect(yield* reasonOf(run(confirmed))).toBe("plan_changed");
          expect(manager.writes()).toEqual([]);
          expect(yield* fileSystem.readFileString(path)).toContain(
            "edited again",
          );
          yield* edit("edited by hand");
          expect((yield* run(confirmed)).applied).toBe(true);
          expect(yield* fileSystem.readFileString(path)).toBe(plan.definition);
        }),
    );

    it.effect(
      "names the path a definition cannot hold, so a person knows which folder to move",
      () =>
        Effect.gen(function* () {
          const made = yield* world();
          const tools = join(made.base, "my tools");
          yield* writeTool(tools, "claude");
          const failure = yield* installService({
            ...made.request,
            searchPath: `${tools}:${made.request.searchPath}`,
          }).pipe(Effect.provide(fakeManager().layer), Effect.flip);
          expect(failure.reason).toBe("path_unsafe");
          expect(failure.message).toContain(`Not plain: '${tools}'.`);
        }),
    );
  });

  describe("a symbolic link where the service writes", () => {
    it.effect.each<readonly [string, (made: World) => string]>([
      ["the definition", definitionPathOf],
      [
        "the folder of the definition",
        (made: World) => dirname(definitionPathOf(made)),
      ],
      ["the log", logPathOf],
      ["the folder of the log", (made: World) => dirname(logPathOf(made))],
    ])(
      "refuses %s as a link for a preview, an install and a remove, and creates nothing behind it",
      ([, placeOf]) =>
        Effect.gen(function* () {
          const manager = fakeManager();
          const made = yield* world();
          const fileSystem = yield* FileSystem.FileSystem;
          const target = join(made.base, "elsewhere");
          const preview: ServiceRequest = {
            ...made.request,
            confirmation: { kind: "none" },
          };
          yield* fileSystem.makeDirectory(dirname(placeOf(made)), {
            recursive: true,
          });
          yield* fileSystem.symlink(target, placeOf(made));
          const reasons = yield* Effect.forEach(
            [
              installService(preview),
              installService(made.request),
              removeService(preview),
              removeService(made.request),
            ],
            (change) => reasonOf(change.pipe(Effect.provide(manager.layer))),
          );
          expect(reasons).toEqual(
            Array.from({ length: 4 }, () => "path_linked"),
          );
          expect(manager.calls).toEqual([]);
          expect(yield* existing(target)).toBe(false);
          expect(yield* fileSystem.readLink(placeOf(made))).toBe(target);
        }),
    );

    it.effect(
      "refuses a link to a real folder too, and writes nothing into it",
      () =>
        Effect.gen(function* () {
          const made = yield* world();
          const fileSystem = yield* FileSystem.FileSystem;
          const target = join(made.base, "elsewhere");
          const folder = dirname(definitionPathOf(made));
          yield* fileSystem.makeDirectory(target);
          yield* fileSystem.makeDirectory(dirname(folder), { recursive: true });
          yield* fileSystem.symlink(target, folder);
          expect(
            yield* reasonOf(
              installService(made.request).pipe(
                Effect.provide(fakeManager().layer),
              ),
            ),
          ).toBe("path_linked");
          expect(yield* fileSystem.readDirectory(target)).toEqual([]);
        }),
    );
  });

  describe("install refuses, and changes nothing", () => {
    refused("a platform without the service", "platform_unsupported", {
      ask: () => ({ platform: "linux" }),
    });
    refused("no selected version", "executable_missing", {
      arrange: (fileSystem, { request }) =>
        fileSystem.remove(request.layout.pointer),
    });
    refused("no launcher", "executable_missing", {
      arrange: (fileSystem, made) => fileSystem.remove(launcherOf(made)),
    });
    refused("a launcher Maia did not write", "executable_not_installed", {
      arrange: (fileSystem, made) =>
        fileSystem.writeFileString(launcherOf(made), "#!/bin/sh\nexec node\n"),
    });
    refused("a launcher that is a link", "executable_not_installed", {
      arrange: (fileSystem, made) =>
        fileSystem
          .rename(launcherOf(made), `${launcherOf(made)}.real`)
          .pipe(
            Effect.andThen(
              fileSystem.symlink(`${launcherOf(made)}.real`, launcherOf(made)),
            ),
          ),
    });
    refused("a selected version that is gone", "executable_not_installed", {
      arrange: (fileSystem, { request }) =>
        fileSystem.remove(programPath(request.layout, VERSION, "maia-node")),
    });
    refused("an interpreter that is gone", "executable_not_installed", {
      arrange: (fileSystem, { base }) =>
        fileSystem.remove(join(base, "runtime/node")),
    });
    refused(
      "a selected-version file Maia did not write",
      "executable_not_installed",
      {
        arrange: (fileSystem, { request }) =>
          fileSystem.writeFileString(request.layout.pointer, "other\n"),
      },
    );
    refused("a home that serves another profile", "profile_not_served", {
      ask: () => ({ profile: "work" }),
    });
    refused("a path a definition cannot hold", "path_unsafe", {
      ask: ({ base }) => ({ userHome: join(base, "ada lovelace") }),
    });
    refused(
      "a vendor CLI in a folder a definition cannot hold",
      "path_unsafe",
      {
        arrange: (fileSystem, { base }) =>
          writeTool(join(base, "my tools"), "claude").pipe(
            Effect.provideService(FileSystem.FileSystem, fileSystem),
          ),
        ask: ({ base, request }) => ({
          searchPath: `${join(base, "my tools")}:${request.searchPath}`,
        }),
      },
    );
    refused("a system that names no temporary directory", "path_unsafe", {
      system: { temporaryAnswer: { exitCode: 1, stdout: "" } },
    });
    refused("a temporary directory that is no absolute path", "path_unsafe", {
      system: { temporaryAnswer: { exitCode: 0, stdout: "T/\n" } },
    });
    refused("a temporary directory a definition cannot hold", "path_unsafe", {
      system: { temporaryDirectory: "/var/folders/<temporary>/T" },
    });
    refused("a definition another hand wrote", "definition_differs", {
      arrange: (fileSystem, made) =>
        fileSystem
          .makeDirectory(dirname(definitionPathOf(made)), { recursive: true })
          .pipe(
            Effect.andThen(
              fileSystem.writeFileString(definitionPathOf(made), "<plist/>\n"),
            ),
          ),
    });
  });

  describe("remove", () => {
    const installed = Effect.gen(function* () {
      const manager = fakeManager();
      const made = yield* world();
      yield* installService(made.request).pipe(Effect.provide(manager.layer));
      return { made, manager };
    });

    it.effect(
      "previews, then stops the service and deletes the definition alone",
      () =>
        Effect.gen(function* () {
          const { made, manager } = yield* installed;
          const fileSystem = yield* FileSystem.FileSystem;
          const database = join(made.base, "state", "maia.sqlite");
          yield* fileSystem.makeDirectory(dirname(database));
          yield* fileSystem.writeFileString(database, "state");
          const remove = (request: ServiceRequest) =>
            removeService(request).pipe(Effect.provide(manager.layer));
          const preview = yield* remove({
            ...made.request,
            confirmation: { kind: "none" },
          });
          expect(preview).toMatchObject({
            applied: false,
            plan: {
              actions: ["unload", "delete"],
              notice: expect.stringMatching(/^Applying stops the Node: /u),
              operation: "remove",
            },
          });
          expect(manager.loaded.has(LABEL)).toBe(true);
          const { applied } = yield* remove(made.request);
          expect(applied).toBe(true);
          expect(manager.writes().at(-1)).toEqual([
            "bootout",
            `gui/501/${LABEL}`,
          ]);
          expect(manager.loaded.has(LABEL)).toBe(false);
          expect(yield* existing(definitionPathOf(made))).toBe(false);
          expect(yield* fileSystem.readFileString(database)).toBe("state");
          expect(yield* existing(logPathOf(made))).toBe(true);
          expect(yield* existing(made.request.layout.pointer)).toBe(true);
          expect(
            yield* existing(
              join(made.request.layout.binDirectory, "maia-node"),
            ),
          ).toBe(true);
        }),
    );

    it.effect("changes nothing when no service is installed", () =>
      Effect.gen(function* () {
        const manager = fakeManager();
        const made = yield* world();
        const { applied, plan } = yield* removeService(made.request).pipe(
          Effect.provide(manager.layer),
        );
        expect(applied).toBe(false);
        expect(plan.actions).toEqual([]);
        expect(manager.writes()).toEqual([]);
      }),
    );

    it.effect(
      "says nothing of a stop when the manager holds no service to stop",
      () =>
        Effect.gen(function* () {
          const { made, manager } = yield* installed;
          manager.loaded.clear();
          const { plan } = yield* removeService({
            ...made.request,
            confirmation: { kind: "none" },
          }).pipe(Effect.provide(manager.layer));
          expect(plan.actions).toEqual(["delete"]);
          expect("notice" in plan).toBe(false);
        }),
    );

    it.effect(
      "binds the confirmation to the definition it deletes, and refuses it over another text",
      () =>
        Effect.gen(function* () {
          const { made, manager } = yield* installed;
          const fileSystem = yield* FileSystem.FileSystem;
          const remove = (request: ServiceRequest) =>
            removeService(request).pipe(Effect.provide(manager.layer));
          const { plan } = yield* remove({
            ...made.request,
            confirmation: { kind: "none" },
          });
          expect(plan.deletes).toMatch(/^[0-9a-f]{64}$/u);
          const confirmed: ServiceRequest = {
            ...made.request,
            confirmation: { digest: plan.digest, kind: "digest" },
          };
          const written = yield* fileSystem.readFileString(
            definitionPathOf(made),
          );
          const writes = manager.writes().length;
          yield* fileSystem.writeFileString(
            definitionPathOf(made),
            `${written}<!-- edited by hand -->\n`,
          );
          expect(yield* reasonOf(remove(confirmed))).toBe("plan_changed");
          expect(manager.writes()).toHaveLength(writes);
          expect(yield* existing(definitionPathOf(made))).toBe(true);
          yield* fileSystem.writeFileString(definitionPathOf(made), written);
          expect((yield* remove(confirmed)).applied).toBe(true);
          expect(yield* existing(definitionPathOf(made))).toBe(false);
        }),
    );

    it.effect("lets install bring the service back", () =>
      Effect.gen(function* () {
        const { made, manager } = yield* installed;
        yield* removeService(made.request).pipe(Effect.provide(manager.layer));
        const { applied } = yield* installService(made.request).pipe(
          Effect.provide(manager.layer),
        );
        expect(applied).toBe(true);
        expect(manager.loaded.has(LABEL)).toBe(true);
      }),
    );

    it.effect("refuses a definition Maia did not write", () =>
      Effect.gen(function* () {
        const { made, manager } = yield* installed;
        const fileSystem = yield* FileSystem.FileSystem;
        yield* fileSystem.writeFileString(definitionPathOf(made), "<plist/>\n");
        const writes = manager.writes().length;
        expect(
          yield* reasonOf(
            removeService(made.request).pipe(Effect.provide(manager.layer)),
          ),
        ).toBe("definition_foreign");
        expect(manager.writes()).toHaveLength(writes);
        expect(yield* existing(definitionPathOf(made))).toBe(true);
      }),
    );

    it.effect(
      "waits while the manager ends the job after bootout, then deletes the definition",
      () =>
        Effect.gen(function* () {
          const manager = fakeManager({ stopReads: 3 });
          const made = yield* world();
          yield* installService(made.request).pipe(
            Effect.provide(manager.layer),
          );
          const removing = yield* removeService(made.request).pipe(
            Effect.provide(manager.layer),
            Effect.forkChild,
          );
          const removed = yield* joinMovingTime(removing);
          expect(removed).toMatchObject({ applied: true });
          expect(manager.loaded.has(LABEL)).toBe(false);
          expect(yield* existing(definitionPathOf(made))).toBe(false);
        }),
    );

    it.effect("fails when the manager still holds the service", () =>
      Effect.gen(function* () {
        const { made } = yield* installed;
        const stuck = Layer.succeed(
          ServiceManager,
          ServiceManager.of({
            run: ([verb]) =>
              Effect.succeed({
                exitCode: verb === "bootout" ? 37 : 0,
                stderr: "Operation already in progress\n",
                stdout: "",
              }),
            temporaryDirectory: temporaryAnswer,
          }),
        );
        const removing = yield* removeService(made.request).pipe(
          Effect.provide(stuck),
          Effect.flip,
          Effect.forkChild,
        );
        const failure = yield* joinMovingTime(removing);
        expect(failure).toMatchObject({ reason: "manager_failed" });
        expect(yield* existing(definitionPathOf(made))).toBe(true);
      }),
    );

    it.effect("refuses a platform without the service", () =>
      Effect.gen(function* () {
        const made = yield* world({ platform: "win32" });
        expect(
          yield* reasonOf(
            removeService(made.request).pipe(
              Effect.provide(fakeManager().layer),
            ),
          ),
        ).toBe("platform_unsupported");
      }),
    );
  });

  describe("show", () => {
    it.effect("reports a service that is not installed", () =>
      Effect.gen(function* () {
        const made = yield* world();
        expect(
          yield* showService(made.request).pipe(
            Effect.provide(fakeManager().layer),
          ),
        ).toEqual({
          definitionPath: definitionPathOf(made),
          descriptor: { path: descriptorPathOf(made), state: "absent" },
          executable: join(made.request.layout.binDirectory, "maia-node"),
          installed: false,
          label: LABEL,
          loaded: false,
          logPath: logPathOf(made),
          profile: PROFILE,
          running: false,
        });
      }),
    );

    it.effect(
      "reports an installed, running service with its process and the PATH its definition pins",
      () =>
        Effect.gen(function* () {
          const manager = fakeManager();
          const made = yield* world();
          const { plan } = yield* installService(made.request).pipe(
            Effect.provide(manager.layer),
          );
          const writes = manager.writes().length;
          const status = yield* showService(made.request).pipe(
            Effect.provide(manager.layer),
          );
          expect(status).toMatchObject({
            installed: true,
            loaded: true,
            pid: 4242,
            running: true,
          });
          expect(status.pinnedPath).toBe(plan.pinnedPath);
          expect(status.pinnedPath).toContain(made.toolDirectory);
          expect(manager.writes()).toHaveLength(writes);
        }),
    );

    it.effect(
      "calls a file Maia did not write foreign, not installed, and reads no PATH from it",
      () =>
        Effect.gen(function* () {
          const made = yield* world();
          const fileSystem = yield* FileSystem.FileSystem;
          const path = definitionPathOf(made);
          yield* fileSystem.makeDirectory(dirname(path), { recursive: true });
          yield* fileSystem.writeFileString(
            path,
            "<plist>\n  <key>PATH</key>\n    <string>/opt/other</string>\n</plist>\n",
          );
          const status = yield* showService(made.request).pipe(
            Effect.provide(fakeManager().layer),
          );
          expect(status).toMatchObject({ foreign: true, installed: false });
          expect("pinnedPath" in status).toBe(false);
        }),
    );

    it.effect.each<readonly [string, Parameters<typeof fakeManager>[0]]>([
      ["no answer", { temporaryAnswer: { exitCode: 1, stdout: "" } }],
      ["a relative path", { temporaryAnswer: { exitCode: 0, stdout: "T\n" } }],
    ])(
      "refuses when the system gives %s for the temporary directory: the descriptor has no known folder",
      ([, system]) =>
        Effect.gen(function* () {
          const made = yield* world();
          expect(
            yield* reasonOf(
              showService(made.request).pipe(
                Effect.provide(fakeManager(system).layer),
              ),
            ),
          ).toBe("path_unsafe");
        }),
    );

    it.effect(
      "reads the temporary directory as unknown when the system program does not run",
      () =>
        Effect.gen(function* () {
          const made = yield* world();
          const silent = Layer.succeed(
            ServiceManager,
            ServiceManager.of({
              run: () =>
                Effect.succeed({ exitCode: 113, stderr: "", stdout: "" }),
              temporaryDirectory: Effect.fail(
                new ServiceError({
                  message: "the system configuration did not start",
                  reason: "manager_failed",
                }),
              ),
            }),
          );
          expect(
            yield* reasonOf(
              showService(made.request).pipe(Effect.provide(silent)),
            ),
          ).toBe("path_unsafe");
        }),
    );

    it.effect("reports a loaded service whose process is not running", () =>
      Effect.gen(function* () {
        const made = yield* world();
        const waiting = Layer.succeed(
          ServiceManager,
          ServiceManager.of({
            run: () =>
              Effect.succeed({
                exitCode: 0,
                stderr: "",
                stdout:
                  "x = {\n\tstate = waiting\n\tsub = {\n\t\tstate = running\n\t\tpid = 7\n\t}\n}\n",
              }),
            temporaryDirectory: temporaryAnswer,
          }),
        );
        expect(
          yield* showService(made.request).pipe(Effect.provide(waiting)),
        ).toMatchObject({ loaded: true, running: false });
      }),
    );

    it.effect(
      "repeats a descriptor the Node wrote, with its process, and says no more",
      () =>
        Effect.gen(function* () {
          const made = yield* world();
          const manager = yield* publish(
            made,
            JSON.stringify(descriptorOf(made)),
          );
          const status = yield* showService(made.request).pipe(
            Effect.provide(manager.layer),
          );
          expect(status).toMatchObject({
            descriptor: {
              path: publishedPathOf(made),
              pid: process.pid,
              state: "ready",
            },
            loaded: false,
            running: false,
          });
          expect(JSON.stringify(status)).not.toMatch(/session|token|origin/iu);
        }),
    );

    it.effect.each<readonly [string, (made: World) => string]>([
      ["text that is no descriptor", () => "{"],
      [
        "a descriptor of another lifecycle owner",
        (made: World) =>
          JSON.stringify({ ...descriptorOf(made), lifecycleOwner: "service" }),
      ],
      [
        "a descriptor that names an origin off this machine",
        (made: World) =>
          JSON.stringify({
            ...descriptorOf(made),
            endpoint: {
              ...descriptorOf(made).endpoint,
              origin: "http://192.0.2.7:43123",
            },
          }),
      ],
    ])("reports %s as invalid", ([, contentOf]) =>
      Effect.gen(function* () {
        const made = yield* world();
        const manager = yield* publish(made, contentOf(made));
        const { descriptor } = yield* showService(made.request).pipe(
          Effect.provide(manager.layer),
        );
        expect(descriptor).toEqual({
          path: publishedPathOf(made),
          state: "invalid",
        });
      }),
    );

    it.effect("refuses a platform without the service", () =>
      Effect.gen(function* () {
        const made = yield* world({ platform: "linux" });
        expect(
          yield* reasonOf(
            showService(made.request).pipe(Effect.provide(fakeManager().layer)),
          ),
        ).toBe("platform_unsupported");
      }),
    );
  });

  describe("the updater agent beside the Node", () => {
    it.effect(
      "writes a private agent that runs the profile's updater every 15 minutes and when its doorbell rings",
      () =>
        Effect.gen(function* () {
          const manager = fakeManager();
          const made = yield* world();
          const fileSystem = yield* FileSystem.FileSystem;
          const { plan } = yield* installService({
            ...made.request,
            updater: true,
          }).pipe(Effect.provide(manager.layer));
          const text = yield* fileSystem.readFileString(updaterPathOf(made));
          expect(
            yield* modeOf(
              join(made.request.userHome, ".local/state/maia/profiles/default"),
            ),
          ).toBe(0o700);
          expect(text).toBe(plan.updaterDefinition);
          expect(yield* modeOf(updaterPathOf(made))).toBe(0o600);
          expect(plan).toMatchObject({
            updaterDefinitionPath: updaterPathOf(made),
            updaterLabel: UPDATER_LABEL,
          });
          const root = made.request.layout.root;
          expect(text).toContain(MANAGED_COMMENT);
          expect(text).toContain(
            `<key>Label</key>\n  <string>${UPDATER_LABEL}</string>`,
          );
          expect(text).toContain(
            [
              `    <string>${join(made.request.layout.binDirectory, "maia-node")}</string>`,
              "    <string>remote</string>",
              "    <string>update</string>",
              "    <string>--config</string>",
              `    <string>${join(root, "updater.json")}</string>`,
              "    <string>--profile</string>",
              "    <string>default</string>",
              "  </array>",
            ].join("\n"),
          );
          expect(text).toContain(
            "<key>StartInterval</key>\n  <integer>900</integer>",
          );
          expect(text).toContain(
            `<key>WatchPaths</key>\n  <array>\n    <string>${join(made.request.userHome, ".local/state/maia/profiles/default/update-requested")}</string>\n  </array>`,
          );
          expect(text).toContain(
            `<key>MAIA_HOME</key>\n    <string>${root}</string>`,
          );
          expect(text).not.toContain("KeepAlive");
          expect(text).not.toContain("RunAtLoad");
        }),
    );

    it.effect(
      "writes the home's updater config for the profile's Node when it has none, and keeps one a person wrote",
      () =>
        Effect.gen(function* () {
          const made = yield* world();
          const fileSystem = yield* FileSystem.FileSystem;
          const configPath = join(made.request.layout.root, "updater.json");
          yield* installService({ ...made.request, updater: true }).pipe(
            Effect.provide(fakeManager().layer),
          );
          const config = yield* readUpdaterConfig(configPath);
          expect(config).toEqual({
            nodes: [
              {
                local: true,
                name: "local",
                profile: "default",
                root: made.request.layout.root,
              },
            ],
          });
          expect(yield* modeOf(configPath)).toBe(0o600);
          const own = '{"nodes":[{"local":true,"name":"mine"}]}\n';
          yield* fileSystem.writeFileString(configPath, own);
          yield* installService({ ...made.request, updater: true }).pipe(
            Effect.provide(fakeManager().layer),
          );
          expect(yield* fileSystem.readFileString(configPath)).toBe(own);
        }),
    );

    it.effect(
      "removes the agent with the Node's service, after stopping it",
      () =>
        Effect.gen(function* () {
          const manager = fakeManager();
          const made = yield* world();
          yield* installService({ ...made.request, updater: true }).pipe(
            Effect.provide(manager.layer),
          );
          const before = manager.writes().length;
          const { applied } = yield* removeService(made.request).pipe(
            Effect.provide(manager.layer),
          );
          expect(applied).toBe(true);
          expect(manager.writes().slice(before)).toEqual([
            ["bootout", `gui/501/${UPDATER_LABEL}`],
            ["bootout", `gui/501/${LABEL}`],
          ]);
          expect(yield* existing(updaterPathOf(made))).toBe(false);
          expect(manager.loaded.has(UPDATER_LABEL)).toBe(false);
        }),
    );

    it.effect(
      "refuses to overwrite an updater agent another hand wrote, and removes the Node beside it",
      () =>
        Effect.gen(function* () {
          const manager = fakeManager();
          const made = yield* world();
          const fileSystem = yield* FileSystem.FileSystem;
          yield* fileSystem.makeDirectory(dirname(updaterPathOf(made)), {
            recursive: true,
          });
          yield* fileSystem.writeFileString(updaterPathOf(made), "<plist/>\n");
          expect(
            yield* reasonOf(
              installService({ ...made.request, updater: true }).pipe(
                Effect.provide(manager.layer),
              ),
            ),
          ).toBe("definition_differs");
          expect(manager.writes()).toEqual([]);
          yield* installService(made.request).pipe(
            Effect.provide(manager.layer),
          );
          const removed = yield* removeService(made.request).pipe(
            Effect.provide(manager.layer),
          );
          expect(removed.plan.actions).toEqual(["unload", "delete"]);
          expect(yield* existing(definitionPathOf(made))).toBe(false);
          expect(yield* fileSystem.readFileString(updaterPathOf(made))).toBe(
            "<plist/>\n",
          );
        }),
    );

    it.effect(
      "writes no agent without --updater, as the Desktop app installs the service",
      () =>
        Effect.gen(function* () {
          const manager = fakeManager();
          const made = yield* world();
          const { plan } = yield* installService(made.request).pipe(
            Effect.provide(manager.layer),
          );
          expect(plan.actions).toEqual(["write", "load"]);
          expect("updaterDefinition" in plan).toBe(false);
          expect(yield* existing(updaterPathOf(made))).toBe(false);
          expect(manager.loaded.has(UPDATER_LABEL)).toBe(false);
        }),
    );
  });

  describe("stop and restart for the updater", () => {
    it.effect(
      "restarts a loaded service with kickstart -k and loads one launchd does not hold",
      () =>
        Effect.gen(function* () {
          const manager = fakeManager();
          const made = yield* world();
          yield* installService(made.request).pipe(
            Effect.provide(manager.layer),
          );
          const before = manager.writes().length;
          yield* restartService(nodeOf(made)).pipe(
            Effect.provide(manager.layer),
          );
          expect(manager.writes().slice(before)).toEqual([
            ["kickstart", "-k", `gui/501/${LABEL}`],
          ]);
          yield* stopService(nodeOf(made)).pipe(Effect.provide(manager.layer));
          yield* restartService(nodeOf(made)).pipe(
            Effect.provide(manager.layer),
          );
          expect(manager.writes().slice(before + 1)).toEqual([
            ["bootout", `gui/501/${LABEL}`],
            ["enable", `gui/501/${LABEL}`],
            ["bootstrap", "gui/501", definitionPathOf(made)],
          ]);
        }),
    );

    it.effect(
      "refuses to stop or start a profile without Maia's service, and asks launchd nothing",
      () =>
        Effect.gen(function* () {
          const manager = fakeManager();
          const made = yield* world();
          expect(
            yield* reasonOf(
              stopService(nodeOf(made)).pipe(Effect.provide(manager.layer)),
            ),
          ).toBe("service_missing");
          expect(
            yield* reasonOf(
              restartService(nodeOf(made)).pipe(Effect.provide(manager.layer)),
            ),
          ).toBe("service_missing");
          expect(manager.calls).toEqual([]);
        }),
    );
  });
});
