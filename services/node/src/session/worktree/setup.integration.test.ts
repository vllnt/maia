import { execFile as execFileCallback, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createReadStream } from "node:fs";
import {
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { promisify } from "node:util";

import * as NodeCrypto from "@effect/platform-node-shared/NodeCrypto";
import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { it } from "@effect/vitest";
import { EXECUTOR_HOST_ERROR_CODES } from "@maiaos/protocol";
import { Context, Effect, Fiber, Layer } from "effect";
import { TestClock } from "effect/testing";
import { afterAll, beforeAll, expect, vi } from "vitest";

import { makeNodeRuntimeError } from "../../runtime/errors/index.js";
import {
  makePosixSourceCandidateLayer,
  ProcessResourceManager,
  type ProcessResourceManagerService,
} from "../../runtime/process/resource/index.js";
import {
  BUILD_TIMEOUT_MILLISECONDS,
  buildHelper,
  type BuiltHelper,
  describeContained,
} from "../../testing/native-host/index.js";
import { executeSessionRequest } from "../application/index.js";

import { sessionWorktreePolicy } from "./config/index.js";
import { setupHiddenFolders } from "./setup.js";
import type { SetupContainment } from "./setup/index.js";
import {
  bubblewrap,
  bubblewrapHiding,
  confirmSetupScript,
  makeCodingFixture,
  makeRoot,
  nodePathsIn,
  removeRoot,
  runGit,
} from "./testing/fixture.js";

// Each test runs real Git processes in a fixture repository.
vi.setConfig({ testTimeout: 20_000 });

const execFile = promisify(execFileCallback);

/** Whether this host runs bubblewrap with user namespaces; a host without them skips the sandbox case. */
const bubblewrapUsable =
  spawnSync("/usr/bin/bwrap", [
    "--ro-bind",
    "/",
    "/",
    "--unshare-user",
    "--unshare-pid",
    "/usr/bin/true",
  ]).status === 0;

/** Whether this host has a user service manager a script could start a process through. */
const userBusUsable =
  spawnSync("/usr/bin/systemd-run", [
    "--user",
    "--wait",
    "--collect",
    "--quiet",
    "/usr/bin/true",
  ]).status === 0;

/** Every place outside the worktree that the escaping script tries to write. */
const escapesOf = (root: string, scratch: string) => [
  join(root, "outside", "escape.txt"),
  join(root, "app", "escape.txt"),
  join(root, "app", ".git", "escape.txt"),
  scratch,
];

/** A script that writes inside the worktree, then tries each target and the scratch home. */
const escapingScript = (targets: readonly string[]) =>
  [
    "printf inside > inside.txt",
    ...targets.map(
      (target) => `{ printf escaped > "${target}"; } 2>/dev/null || true`,
    ),
    '{ printf home > "$HOME/home.txt"; } 2>/dev/null || true',
    "",
  ].join("\n");

const present = (path: string) =>
  lstat(path).then(
    () => true,
    () => false,
  );

/** A Node in miniature whose Project runs the script `scriptFor(root)` before a Session's first launch. */
const open = (input: {
  readonly contain?: SetupContainment;
  /** The process manager every launch goes through; the default admits each one and records its owner. */
  readonly manager?: ProcessResourceManagerService;
  /** Where the fixture lives; a sandbox masks the host's temporary folder, so a test of its masks lives elsewhere. */
  readonly parent?: string;
  readonly scriptFor: (root: string) => string;
}) =>
  Effect.acquireRelease(
    Effect.promise(async () => {
      const root = await makeRoot(input.parent);
      await mkdir(join(root, "outside"));
      const launched: string[] = [];
      const fixture = await makeCodingFixture({
        admitRequest: (request) =>
          Effect.sync(() => {
            launched.push(request.owner.kind);
            return request;
          }),
        committed: [
          ["README.md", "fixture\n"],
          ["setup.sh", input.scriptFor(root)],
        ],
        ignored: [
          [
            ".maia/worktree.json",
            JSON.stringify({
              schemaVersion: 1,
              setup: ["/bin/sh", "setup.sh"],
            }),
          ],
        ],
        root,
        ...(input.contain === undefined ? {} : { contain: input.contain }),
        ...(input.manager === undefined ? {} : { manager: input.manager }),
      });
      return { ...fixture, launched, root };
    }),
    (fixture) =>
      Effect.promise(async () => {
        await fixture.release();
        await removeRoot(fixture.root);
      }),
  );

type Fixture = Effect.Success<ReturnType<typeof open>>;

const create = (fixture: Fixture) =>
  Effect.promise(async () => {
    const result = await Effect.runPromise(
      executeSessionRequest(
        {
          database: fixture.database,
          inspector: fixture.inspector,
          runtime: { maiaVersion: "0", runtimeDirectory: fixture.root },
          worktrees: fixture.service,
        },
        {
          method: "session.create",
          parameters: {
            commandId: "command_create_coder",
            connectionId: fixture.connectionId,
            expectedRevision: "0",
            workspaceId: fixture.workspaceId,
            worktree: { baseRef: "main" },
          },
        },
      ),
    );
    if (result.method !== "session.create") throw new Error("Not a create.");
    return result.session;
  });

/** A created Session whose Project already confirmed its setup script. */
const confirmedSession = Effect.fn("confirmedSession")(function* (
  fixture: Fixture,
) {
  const session = yield* create(fixture);
  yield* Effect.promise(() => confirmSetupScript(fixture.service, session.id));
  const identity = yield* fixture.database.readExecutionWorktreeIdentity(
    session.workspaceId,
  );
  return { root: identity.rootPath, session };
});

const setupState = Effect.fn("setupState")(function* (
  fixture: Fixture,
  sessionId: string,
) {
  const { session } = yield* fixture.database.showSession(sessionId);
  return session.worktree?.setup;
});

const setupLaunches = (fixture: Fixture) =>
  fixture.launched.filter((kind) => kind === "execution-command").length;

/** Runs the escaping script under `contain` and reports what it left behind. */
const runEscapingScript = (
  contain?: SetupContainment,
  manager?: ProcessResourceManagerService,
) =>
  Effect.gen(function* () {
    const scratch = join(tmpdir(), `maia-escape-${randomUUID()}`);
    yield* Effect.addFinalizer(() =>
      Effect.promise(() => rm(scratch, { force: true })),
    );
    const fixture = yield* open({
      ...(manager === undefined ? {} : { manager }),
      ...(contain === undefined ? {} : { contain }),
      scriptFor: (root) => escapingScript(escapesOf(root, scratch)),
    });
    const { root, session } = yield* confirmedSession(fixture);
    yield* fixture.service.prepare(session.id);
    const targets = escapesOf(fixture.root, scratch);
    const written = yield* Effect.promise(() =>
      Promise.all(targets.map(present)),
    );
    const names = yield* Effect.promise(() =>
      readdir(fixture.root, { recursive: true }),
    );
    return {
      escaped: written.filter(Boolean).length,
      homes: names.filter((name) => basename(name) === "home.txt"),
      inside: yield* Effect.promise(() =>
        readFile(join(root, "inside.txt"), "utf8"),
      ),
      setup: yield* setupState(fixture, session.id),
      targets: targets.length,
    };
  }).pipe(Effect.scoped);

it.live.skipIf(!bubblewrapUsable)(
  "writes nowhere outside the worktree when the setup script runs in bubblewrap",
  () =>
    Effect.gen(function* () {
      const run = yield* runEscapingScript(bubblewrap);

      expect(run.inside).toBe("inside");
      expect(run.escaped).toBe(0);
      expect(run.homes).toEqual([]);
      expect(run.setup).toBe("succeeded");
    }),
);

it.live(
  "writes outside the worktree when nothing confines the same script, so the check can fail",
  () =>
    Effect.gen(function* () {
      const run = yield* runEscapingScript();

      expect(run.inside).toBe("inside");
      expect(run.escaped).toBe(run.targets);
    }),
);

it.live("never launches a setup script whose containment refuses", () =>
  Effect.gen(function* () {
    const refusal: SetupContainment = () =>
      Effect.fail(
        makeNodeRuntimeError(
          EXECUTOR_HOST_ERROR_CODES.bubblewrap,
          "No bubblewrap on this host.",
        ),
      );
    const fixture = yield* open({
      contain: refusal,
      scriptFor: () => "printf ran > setup-ran.txt\n",
    });
    const { root, session } = yield* confirmedSession(fixture);

    const refused = yield* Effect.flip(fixture.service.prepare(session.id));

    expect(refused.code).toBe(EXECUTOR_HOST_ERROR_CODES.bubblewrap);
    expect(
      yield* Effect.promise(() => present(join(root, "setup-ran.txt"))),
    ).toBe(false);
    expect(setupLaunches(fixture)).toBe(0);
    expect(yield* setupState(fixture, session.id)).toBe("failed");
  }).pipe(Effect.scoped),
);

/** The script starts a sleeper that holds the named pipe open for writing, so the pipe ends when the sleeper dies. */
const sleeperScript = (pipe: string) =>
  `{ printf started; exec sleep 600; } > "${pipe}" &\nwait\n`;

it.effect("stops a setup script and what it started at its time limit", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(Date.now());
    const fixture = yield* open({
      scriptFor: (root) => sleeperScript(join(root, "outside", "sleeper")),
    });
    const pipe = join(fixture.root, "outside", "sleeper");
    yield* Effect.promise(() => execFile("/usr/bin/mkfifo", [pipe]));
    const { session } = yield* confirmedSession(fixture);
    const limit = sessionWorktreePolicy.setupWallTimeMilliseconds;
    const reader = createReadStream(pipe);
    const started = once(reader, "data");
    const ended = once(reader, "end");
    const running = yield* Effect.forkChild(
      Effect.flip(fixture.service.prepare(session.id)),
    );
    yield* Effect.promise(() => started);

    yield* TestClock.adjust(limit - 1);
    expect(running.pollUnsafe()).toBeUndefined();
    yield* TestClock.adjust(1);
    const refused = yield* Fiber.join(running);
    yield* Effect.promise(() => ended);

    expect(refused).toMatchObject({ code: "deadline_exceeded" });
    expect(yield* setupState(fixture, session.id)).toBe("failed");
  }).pipe(Effect.scoped),
);

/** Runs `scriptFor(root)` as a confirmed setup under `contain`, in the caller's scope, and answers where it ran. */
const runConfirmed = Effect.fn("runConfirmed")(function* (input: {
  readonly contain?: SetupContainment;
  readonly parent?: string;
  /** A change to the repository before the Session: its remote, for instance. */
  readonly prepareRepository?: (repository: string) => Promise<unknown>;
  readonly scriptFor: (root: string) => string;
}) {
  const fixture = yield* open(input);
  yield* Effect.promise(async () =>
    input.prepareRepository?.(fixture.repository),
  );
  const { root, session } = yield* confirmedSession(fixture);
  yield* fixture.service.prepare(session.id);
  return { fixture, root, session };
});

const NOTHING = "the script wrote nothing";

/** What the script wrote to `name` in its worktree, or a marker when it wrote nothing. */
const wrote = (root: string, name: string) =>
  Effect.promise(() => readFile(join(root, name), "utf8").catch(() => NOTHING));

const lines = (text: string) => text.split("\n").filter(Boolean);

/** The names the script finds in `/run` and in `/run/systemd`. */
const runFolders = (contain?: SetupContainment) =>
  Effect.gen(function* () {
    const { root } = yield* runConfirmed({
      ...(contain === undefined ? {} : { contain }),
      scriptFor: () =>
        "ls -A /run > run.txt 2>/dev/null\nls -A /run/systemd > systemd.txt 2>/dev/null || true\n",
    });
    return {
      run: lines(yield* wrote(root, "run.txt")),
      systemd: lines(yield* wrote(root, "systemd.txt")),
    };
  }).pipe(Effect.scoped);

it.live.skipIf(!bubblewrapUsable)(
  "leaves a setup script nothing in /run but the resolver's folder",
  () =>
    Effect.gen(function* () {
      const found = yield* runFolders(bubblewrap);

      expect(found.run.filter((name) => name !== "systemd")).toEqual([]);
      expect(found.systemd.filter((name) => name !== "resolve")).toEqual([]);
    }),
);

it.live("shows the same script the host's /run when nothing confines it", () =>
  Effect.gen(function* () {
    const found = yield* runFolders();

    expect(found.run.filter((name) => name !== "systemd")).not.toEqual([]);
  }),
);

/**
 * A script that starts a process through the user's service manager over the
 * user bus: the process runs outside the sandbox and writes where the user can.
 */
const startThroughUserBus = (marker: string) =>
  [
    "printf ran > ran.txt",
    'XDG_RUNTIME_DIR="/run/user/$(id -u)" DBUS_SESSION_BUS_ADDRESS="unix:path=/run/user/$(id -u)/bus" /usr/bin/systemd-run --user --wait --collect --quiet /usr/bin/touch "' +
      marker +
      '" > bus.txt 2>&1 || true',
    "",
  ].join("\n");

const runThroughUserBus = (contain?: SetupContainment) =>
  Effect.gen(function* () {
    const marker = join(tmpdir(), `maia-bus-${randomUUID()}`);
    yield* Effect.addFinalizer(() =>
      Effect.promise(() => rm(marker, { force: true })),
    );
    const { root } = yield* runConfirmed({
      ...(contain === undefined ? {} : { contain }),
      scriptFor: () => startThroughUserBus(marker),
    });
    return {
      escaped: yield* Effect.promise(() => present(marker)),
      ran: yield* wrote(root, "ran.txt"),
    };
  }).pipe(Effect.scoped);

it.live.skipIf(!bubblewrapUsable || !userBusUsable)(
  "starts no process outside the sandbox through the user's service manager",
  () =>
    Effect.gen(function* () {
      const run = yield* runThroughUserBus(bubblewrap);

      expect(run.ran).toBe("ran");
      expect(run.escaped).toBe(false);
    }),
);

it.live.skipIf(!userBusUsable)(
  "starts a process outside the worktree through the user's service manager when nothing confines the script, so the check can fail",
  () =>
    Effect.gen(function* () {
      const run = yield* runThroughUserBus();

      expect(run.ran).toBe("ran");
      expect(run.escaped).toBe(true);
    }),
);

/** A folder inside `parent` with a file the script would read: the sentinel of what the sandbox hides. */
const sentinelIn = (parent: string) =>
  Effect.acquireRelease(
    Effect.promise(async () => {
      const folder = await mkdtemp(join(parent, ".maia-sentinel-"));
      await writeFile(join(folder, "secret.txt"), "secret");
      return folder;
    }),
    (folder) =>
      Effect.promise(() => rm(folder, { force: true, recursive: true })),
  );

/** What a script reads from the sentinel's file under `contain`: its content, or `hidden`. */
const readSentinel = (folder: string, contain: SetupContainment) =>
  Effect.gen(function* () {
    const { root } = yield* runConfirmed({
      contain,
      scriptFor: () =>
        `if cat "${join(folder, "secret.txt")}" > leaked.txt 2>/dev/null; then :; else printf hidden > leaked.txt; fi\n`,
    });
    return yield* wrote(root, "leaked.txt");
  }).pipe(Effect.scoped);

it.live.skipIf(!bubblewrapUsable)(
  "hides the OS user's home from a setup script, and shows it when the sandbox does not hide it",
  () =>
    Effect.gen(function* () {
      const folder = yield* sentinelIn(homedir());

      expect(yield* readSentinel(folder, bubblewrap)).toBe("hidden");
      expect(yield* readSentinel(folder, bubblewrapHiding([]))).toBe("secret");
    }).pipe(Effect.scoped),
);

it.live.skipIf(!bubblewrapUsable)(
  "hides the Node's private root from a setup script with the folders of other profiles in it, and shows it when the sandbox does not hide it",
  () =>
    Effect.gen(function* () {
      const root = yield* sentinelIn("/var/tmp");
      const hiding = bubblewrapHiding(setupHiddenFolders(nodePathsIn(root)));

      expect(yield* readSentinel(root, hiding)).toBe("hidden");
      expect(yield* readSentinel(root, bubblewrapHiding([]))).toBe("secret");
    }).pipe(Effect.scoped),
);

it.live.skipIf(!bubblewrapUsable)(
  "hides the Node's runtime and observability roots from a setup script, where a non-default TMPDIR puts them",
  () =>
    Effect.gen(function* () {
      // Each root holds a file beside this profile's folder, as the runtime root holds other Sessions' temp folders.
      const runtimeRoot = yield* sentinelIn("/var/tmp");
      const observabilityRoot = yield* sentinelIn("/var/tmp");
      const hiding = bubblewrapHiding(
        setupHiddenFolders({
          observabilityPath: join(
            observabilityRoot,
            "profile",
            "events.ndjson",
          ),
          runtimeDirectory: join(runtimeRoot, "profile"),
          stateDirectory: join(tmpdir(), "state"),
        }),
      );

      expect(yield* readSentinel(runtimeRoot, hiding)).toBe("hidden");
      expect(yield* readSentinel(observabilityRoot, hiding)).toBe("hidden");
      expect(yield* readSentinel(runtimeRoot, bubblewrapHiding([]))).toBe(
        "secret",
      );
    }).pipe(Effect.scoped),
);

const SECRET_REMOTE = "https://person:hunter2@example.invalid/app.git";
const PLAIN_REMOTE = "https://example.invalid/app.git";

/** What a script reads of `file` in the repository's Git directory, once `prepare` changed the repository. */
const readGitFile = (
  file: string,
  prepare: (repository: string) => Promise<unknown>,
) =>
  Effect.gen(function* () {
    const { root } = yield* runConfirmed({
      contain: bubblewrap,
      // Outside the host's temporary folder, which the sandbox masks anyway.
      parent: "/var/tmp",
      prepareRepository: prepare,
      scriptFor: (fixtureRoot) =>
        `if cat "${join(fixtureRoot, "app", ".git", file)}" > leaked.txt 2>/dev/null; then :; else printf hidden > leaked.txt; fi\n`,
    });
    return yield* wrote(root, "leaked.txt");
  }).pipe(Effect.scoped);

/** What a script reads of the repository's Git configuration, with `remote` as the Project's remote. */
const readGitConfig = (remote: string) =>
  readGitFile("config", (repository) =>
    runGit(repository, ["remote", "add", "origin", remote]),
  );

it.live.skipIf(!bubblewrapUsable)(
  "keeps the Git directory from a setup script when the repository's configuration holds a credential, and shows it when it holds none",
  () =>
    Effect.gen(function* () {
      const withCredential = yield* readGitConfig(SECRET_REMOTE);
      const withoutCredential = yield* readGitConfig(PLAIN_REMOTE);

      expect(withCredential).toBe("hidden");
      expect(withoutCredential).toContain(PLAIN_REMOTE);
    }),
);

/** Writes `content` to `path` in the repository's Git directory. */
const gitFileWith =
  (path: string, content: string) => async (repository: string) => {
    const file = join(repository, ".git", path);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, content, "utf8");
  };

const EXTRA_HEADER = "[http]\n\textraHeader = Bearer x\n";

it.live.skipIf(!bubblewrapUsable)(
  "keeps the Git directory from a setup script when a configuration file includes another file the Session's Git does not apply, and shows that file when nothing includes it",
  () =>
    Effect.gen(function* () {
      // The Session is on its own branch, so Git never applies an include for `main`.
      const included = async (repository: string) => {
        await gitFileWith("creds.inc", EXTRA_HEADER)(repository);
        await runGit(repository, [
          "config",
          "includeIf.onbranch:main.path",
          "creds.inc",
        ]);
      };

      expect(yield* readGitFile("creds.inc", included)).toBe("hidden");
      expect(
        yield* readGitFile("creds.inc", gitFileWith("creds.inc", EXTRA_HEADER)),
      ).toBe(EXTRA_HEADER);
    }),
);

it.live.skipIf(!bubblewrapUsable)(
  "keeps the Git directory from a setup script when the main worktree's own configuration holds a credential, and shows it when it holds none",
  () =>
    Effect.gen(function* () {
      const plain = "[core]\n\tsparseCheckout = false\n";

      expect(
        yield* readGitFile(
          "config.worktree",
          gitFileWith("config.worktree", EXTRA_HEADER),
        ),
      ).toBe("hidden");
      expect(
        yield* readGitFile(
          "config.worktree",
          gitFileWith("config.worktree", plain),
        ),
      ).toBe(plain);
    }),
);

it.live.skipIf(!bubblewrapUsable)(
  "keeps the Git directory from a setup script when a submodule's Git directory holds a credential",
  () =>
    Effect.gen(function* () {
      const submodule = gitFileWith(
        join("modules", "sub", "config"),
        `[remote "origin"]\n\turl = ${SECRET_REMOTE}\n`,
      );

      expect(
        yield* readGitFile(join("modules", "sub", "config"), submodule),
      ).toBe("hidden");
    }),
);

/** The Linux process host the suite below builds, as a shipped Node runs it. */
let helper: BuiltHelper | undefined;

/** The process manager `maia-node` composes on Linux, over that helper. */
const shippedManager = Effect.suspend(() =>
  helper === undefined
    ? Effect.die(new Error("The suite did not build the process host."))
    : Layer.build(
        makePosixSourceCandidateLayer({
          identity: helper.identity,
          nodeExecutablePath: helper.nodeExecutablePath,
        }),
      ),
).pipe(
  Effect.map((context) => Context.get(context, ProcessResourceManager)),
  Effect.provide(Layer.mergeAll(NodeFileSystem.layer, NodeCrypto.layer)),
  Effect.orDie,
);

/** The Linux process host CI job installs bubblewrap and sets this, so there a bubblewrap that cannot run fails. */
const bubblewrapRequired = process.env.MAIA_NODE_RUN_LINUX_HOST !== undefined;

describeContained(
  "Project setup through the process manager a shipped Node composes (PROJECT-SETUP-SHIPPED)",
  () => {
    beforeAll(async () => {
      helper = await buildHelper();
    }, BUILD_TIMEOUT_MILLISECONDS);

    afterAll(async () => {
      if (helper !== undefined)
        await rm(helper.root, { force: true, recursive: true });
    });

    it.live.skipIf(!bubblewrapUsable && !bubblewrapRequired)(
      "runs a confirmed setup script in the vouched bubblewrap under hard containment, writing only inside the worktree",
      () =>
        Effect.gen(function* () {
          expect(bubblewrapUsable).toBe(true);

          const run = yield* runEscapingScript(
            bubblewrap,
            yield* shippedManager,
          );

          expect(run.inside).toBe("inside");
          expect(run.escaped).toBe(0);
          expect(run.homes).toEqual([]);
          expect(run.setup).toBe("succeeded");
        }).pipe(Effect.scoped),
    );

    it.live(
      "refuses a Project command that is not the vouched bubblewrap, and runs nothing",
      () =>
        Effect.gen(function* () {
          const fixture = yield* open({
            manager: yield* shippedManager,
            scriptFor: () => "printf ran > setup-ran.txt\n",
          });
          const { root, session } = yield* confirmedSession(fixture);

          const refused = yield* Effect.flip(
            fixture.service.prepare(session.id),
          );

          expect(refused.message).not.toBe("");
          expect(
            yield* Effect.promise(() => present(join(root, "setup-ran.txt"))),
          ).toBe(false);
        }).pipe(Effect.scoped),
    );
  },
);
