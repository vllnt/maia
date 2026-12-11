import { it } from "@effect/vitest";
import {
  BRIDGE_PROTOCOL,
  localNodeStatusResultSchema,
  type RemoteNodeInstallPlan,
  type RemoteNodeRegisterPreviewResult,
} from "@maiaos/protocol";
import { bridgeScript, sshCommandArguments } from "@maiaos/sdk/node/effect";
import {
  type Duration,
  Effect,
  Fiber,
  Layer,
  Redacted,
  Semaphore,
  Sink,
  Stream,
} from "effect";
import * as Spawner from "effect/process/ChildProcessSpawner";
import { TestClock } from "effect/testing";
import { describe, expect } from "vitest";

import { unavailableProcessResourceManagerHealth } from "../../runtime/process/resource/index.js";
import { openPortLeaseDatabase } from "../../testing/port-lease-database.js";
import { sshRemoteCommand } from "../command/index.js";
import { platformLayer } from "../testing/host.js";
import { SOURCE_BUILD } from "../testing/release.js";

import { executeRemoteNodeRequest } from "./application.js";
import {
  type InstallInput,
  installInputDigest,
  type RemoteNodeRequest,
} from "./contract.js";
import { makeRemoteNodeJobs } from "./jobs.js";
import { makeRemoteNodeStore } from "./store.js";

/** A command word as the process sees it: a redacted word's own value. */
const plainWord = (word: Redacted.Redacted | string): string =>
  Redacted.isRedacted(word) ? Redacted.value(word) : word;

const HOST = "lab-1";
const HOME = "/home/lab";
const LAUNCHER = "/home/lab/lab/1/bridge";
/** Install's default layout under HOME, for the default profile. */
const LAYOUT = `${HOME}/.maia/profiles/default/bridge`;

/** What the fake ssh answers for a bridge: the Node's greeting, or ssh's failure. */
type Greeting =
  | {
      readonly instanceId?: string;
      readonly kind: "greet";
      readonly profile?: string;
      readonly protocol?: string;
    }
  | { readonly kind: "fail"; readonly stderr: string };

type Exit = {
  readonly exitCode: number;
  readonly stderr: string;
  readonly stdout: string;
};

const HOST_KEY_UNKNOWN =
  "No ED25519 host key is known for lab-1 and you have requested strict checking.\nHost key verification failed.\n";

const helloLine = (answer: Extract<Greeting, { kind: "greet" }>): string =>
  `${JSON.stringify({
    protocol: answer.protocol ?? BRIDGE_PROTOCOL,
    status: localNodeStatusResultSchema.parse({
      instanceId: answer.instanceId ?? "instance_lab_1",
      lifecycle: "ready",
      method: "node.status",
      pid: 7,
      processResources: unavailableProcessResourceManagerHealth,
      profile: answer.profile ?? "default",
      startedAt: "2026-10-28T09:00:00.000Z",
      storage: {
        integrity: "ok",
        journalMode: "wal",
        schemaTag: "maia.node-storage/v1",
        schemaVersion: 1,
      },
    }),
    type: "ready",
    version: "0.0.0",
  })}\n`;

const exitOf = (greeting: Greeting | undefined): Exit =>
  greeting?.kind === "greet"
    ? { exitCode: 0, stderr: "", stdout: helloLine(greeting) }
    : { exitCode: 255, stderr: greeting?.stderr ?? "", stdout: "" };

const bytes = (text: string) => Stream.make(new TextEncoder().encode(text));

/**
 * `ssh` as the Node's real adapter runs it. Each spawn records the script it
 * carries; a HOME read gets `home`, a bridge the next greeting (the last one
 * repeats). With `answerAfter`, each answer arrives that much later.
 */
const fakeSsh = (
  greetings: readonly Greeting[],
  home?: Exit,
  answerAfter: Duration.Input = 0,
) => {
  const spawned: (readonly string[])[] = [];
  const scripts: string[] = [];
  const spawner = Spawner.make((command) =>
    Effect.sync(() => {
      const arguments_ =
        command._tag === "StandardCommand" ? command.args.map(plainWord) : [];
      spawned.push(arguments_);
      const script = Buffer.from(arguments_.at(-1) ?? "", "base64").toString(
        "utf8",
      );
      scripts.push(script);
      const greeted = scripts.filter((each) => !each.includes("$HOME")).length;
      const answer = script.includes("$HOME")
        ? (home ?? { exitCode: 0, stderr: "", stdout: `${HOME}\n` })
        : exitOf(greetings[Math.min(greeted, greetings.length) - 1]);
      return Spawner.makeHandle({
        all: Stream.empty,
        exitCode: Effect.succeed(Spawner.ExitCode(answer.exitCode)),
        exitStatus: Effect.succeed<Spawner.ExitStatus>({
          _tag: "Exited",
          code: Spawner.ExitCode(answer.exitCode),
        }),
        getInputFd: () => Sink.drain,
        getOutputFd: () => Stream.empty,
        isRunning: Effect.succeed(false),
        kill: () => Effect.void,
        pid: Spawner.ProcessId(1),
        stderr: bytes(answer.stderr),
        stdin: Sink.drain,
        stdout: Stream.unwrap(
          Effect.as(Effect.sleep(answerAfter), bytes(answer.stdout)),
        ),
        unref: Effect.succeed(Effect.void),
      });
    }),
  );
  const hostLayer = (host: string) =>
    sshRemoteCommand(host).pipe(
      Layer.provide(Layer.succeed(Spawner.ChildProcessSpawner, spawner)),
    );
  return { hostLayer, scripts, spawned };
};

const registry = (
  greetings: readonly Greeting[],
  home?: Exit,
  answerAfter?: Duration.Input,
) =>
  Effect.gen(function* () {
    const ssh = fakeSsh(greetings, home, answerAfter);
    const database = openPortLeaseDatabase();
    const store = makeRemoteNodeStore({
      database,
      semaphore: yield* Semaphore.make(1),
    });
    const jobs = yield* makeRemoteNodeJobs({
      hostLayer: ssh.hostLayer,
      platform: platformLayer,
      release: SOURCE_BUILD,
      store,
    });
    const run = (request: RemoteNodeRequest) =>
      executeRemoteNodeRequest({ jobs, profile: "dev-test", store }, request);
    return { database, run, scripts: ssh.scripts, spawned: ssh.spawned, store };
  });

type Registry = Effect.Success<ReturnType<typeof registry>>;

type RegisterOptions = {
  readonly commandId?: string;
  /** Leaves the launcher to install's layout under HOME. */
  readonly layout?: boolean;
  readonly profile?: string;
};

const previewRegister = (
  context: Registry,
  name = "lab-1",
  options: RegisterOptions = {},
) =>
  context.run({
    method: "node.remote.register.preview",
    parameters: {
      commandId: options.commandId ?? `command_register_${name}`,
      host: HOST,
      ...(options.layout === true ? {} : { launcherPath: LAUNCHER }),
      name,
      ...(options.profile === undefined ? {} : { profile: options.profile }),
    },
  }) as Effect.Effect<
    RemoteNodeRegisterPreviewResult,
    { readonly code: string; readonly message: string }
  >;

/** The confirmation a client sends back: the preview's inputs and proof. */
const confirmOf = (
  preview: RemoteNodeRegisterPreviewResult,
  options: RegisterOptions = {},
): RemoteNodeRequest => ({
  method: "node.remote.register.confirm",
  parameters: {
    commandId: preview.commandId,
    host: HOST,
    inputDigest: preview.inputDigest,
    ...(options.layout === true ? {} : { launcherPath: LAUNCHER }),
    name: preview.name,
    planDigest: preview.planDigest,
    proof: preview.proof,
    ...(options.profile === undefined ? {} : { profile: options.profile }),
  },
});

const codeOf = (
  effect: Effect.Effect<unknown, { readonly code: string }>,
): Effect.Effect<string> =>
  Effect.flip(effect).pipe(
    Effect.map((error) => error.code),
    Effect.orElseSucceed(() => "succeeded"),
  );

/** Previews and confirms one register; the record it returns is `ready`. */
const registered = (
  context: Registry,
  name = "lab-1",
  options: RegisterOptions = {},
) =>
  Effect.flatMap(previewRegister(context, name, options), (preview) =>
    context.run(confirmOf(preview, options)),
  );

const PLAN_DIGEST = `sha256:${"c".repeat(64)}`;

/** An install's inputs and plan for this host, whose launcher is install's layout. */
const install = (name: string, commandId: string) => {
  const input: InstallInput = {
    commandId,
    host: HOST,
    keep: 3,
    name,
    nodeRuntime: "/stage/node",
    profile: "default",
    release: "/stage/maia-node.release.json",
    root: "~/.maia",
  };
  const plan: RemoteNodeInstallPlan = {
    cli: {
      path: `${HOME}/.maia/versions/0.1.0-abcdefabcdef/bin/maia`,
      sha256: "c".repeat(64),
    },
    executorChanges: [],
    executors: [],
    keep: 3,
    launcherPath: LAYOUT,
    maiaVersion: "0.1.0",
    mode: "install",
    path: `${HOME}/.maia/runtime/node-a/bin:/usr/bin:/bin`,
    profile: "default",
    prune: { releases: [], runtimes: [] },
    releaseId: "0.1.0-abcdefabcdef",
    root: `${HOME}/.maia`,
    runtimeId: "node-abcdefabcdef",
    unitName: "maia-node-default.service",
    uploadBytes: 10,
  };
  return { input, plan };
};

/** Previews an install through the store, as its probe would have planned it. */
const previewInstall = (context: Registry, name: string, commandId: string) => {
  const actorId = "actor_local_user";
  const { input, plan } = install(name, commandId);
  return Effect.map(
    context.store.issueInstallPreview({
      actorId,
      commandId,
      host: HOST,
      inputDigestFor: (expectedRevision) =>
        installInputDigest({
          actorId,
          expectedRevision,
          parameters: input,
          planDigest: PLAN_DIGEST,
        }),
      name,
      plan,
    }),
    (issued) => ({ actorId, input, issued }),
  );
};

describe("registering a running Node", () => {
  it.effect(
    "greets over the ssh arguments --node uses and records it registered and ready",
    () =>
      Effect.gen(function* () {
        const context = yield* registry([{ kind: "greet" }]);
        const preview = yield* previewRegister(context);
        expect(preview.plan).toEqual({
          host: HOST,
          instanceId: "instance_lab_1",
          launcherPath: LAUNCHER,
          maiaVersion: "0.0.0",
          profile: "default",
        });
        expect(context.spawned).toEqual([
          sshCommandArguments({ host: HOST, script: bridgeScript(LAUNCHER) }),
        ]);
        expect(context.spawned[0]).toEqual(
          expect.arrayContaining([
            "BatchMode=yes",
            "StrictHostKeyChecking=yes",
          ]),
        );
        const confirmed = yield* context.run(confirmOf(preview));
        expect(confirmed).toMatchObject({
          delivery: "new",
          method: "node.remote.register.confirm",
          node: {
            host: HOST,
            launcherPath: LAUNCHER,
            name: "lab-1",
            origin: "registered",
            profile: "default",
            revision: "1",
            state: "ready",
          },
          receipt: { commandId: "command_register_lab-1" },
        });
        const listed = yield* context.store.list(false);
        expect(listed).toHaveLength(1);
        expect(listed[0]).not.toHaveProperty("root");
        expect(listed[0]).not.toHaveProperty("unitName");
        // The NOT NULL root column holds the launcher of a Node with no root.
        expect(
          context.database
            .prepare("SELECT root FROM remote_nodes WHERE name = 'lab-1'")
            .get(),
        ).toEqual({ root: LAUNCHER });
      }).pipe(Effect.scoped),
  );

  it.effect(
    "without a launcher, reads HOME once for install's layout and confirms against that launcher",
    () =>
      Effect.gen(function* () {
        const context = yield* registry([{ kind: "greet" }]);
        const layout = { layout: true };
        const preview = yield* previewRegister(context, "lab-1", layout);
        expect(preview.plan.launcherPath).toBe(LAYOUT);
        const confirmed = yield* context.run(confirmOf(preview, layout));
        expect(confirmed).toMatchObject({ node: { launcherPath: LAYOUT } });
        expect(context.scripts).toEqual([
          `printf '%s\\n' "$HOME"`,
          bridgeScript(LAYOUT),
          bridgeScript(LAYOUT),
        ]);
        const other = yield* registry([{ kind: "greet", profile: "lab" }]);
        const lab = yield* previewRegister(other, "lab-2", {
          layout: true,
          profile: "lab",
        });
        expect(lab.plan.launcherPath).toBe(`${HOME}/.maia/profiles/lab/bridge`);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "answers within one Node API request: the HOME read and the greeting share one 4 s budget",
    () =>
      Effect.gen(function* () {
        const context = yield* registry(
          [{ kind: "greet" }],
          undefined,
          "3 seconds",
        );
        const fiber = yield* Effect.forkChild(
          Effect.flip(previewRegister(context, "lab-1", { layout: true })),
        );
        yield* TestClock.adjust("7 seconds");
        expect(yield* Fiber.join(fiber)).toMatchObject({
          code: "transport_failed",
          message: `${HOST} did not greet within 4 seconds.`,
        });
        expect(yield* context.store.list(true)).toEqual([]);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "refuses a HOME that is not a plain absolute path instead of building a launcher from it",
    () =>
      Effect.gen(function* () {
        const home = { exitCode: 0, stderr: "", stdout: "/a$'\n" };
        const context = yield* registry([{ kind: "greet" }], home);
        expect(
          yield* Effect.flip(
            previewRegister(context, "lab-1", { layout: true }),
          ),
        ).toMatchObject({
          code: "transport_failed",
          message: expect.stringMatching(/no plain absolute HOME/u),
        });
        expect(context.scripts).toEqual([`printf '%s\\n' "$HOME"`]);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "reconciles a retried confirmation from its receipt without reaching the host",
    () =>
      Effect.gen(function* () {
        const context = yield* registry([{ kind: "greet" }]);
        const preview = yield* previewRegister(context);
        const first = yield* context.run(confirmOf(preview));
        const greetings = context.spawned.length;
        const retried = yield* context.run(confirmOf(preview));
        expect(retried).toMatchObject({
          delivery: "duplicate",
          receipt: (first as { readonly receipt: unknown }).receipt,
        });
        expect(context.spawned).toHaveLength(greetings);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "refuses a host key ssh does not trust, never trusting it, for the greeting and the HOME read",
    () =>
      Effect.gen(function* () {
        const refused = { exitCode: 255, stderr: HOST_KEY_UNKNOWN, stdout: "" };
        const greeting = yield* registry([
          { kind: "fail", stderr: HOST_KEY_UNKNOWN },
        ]);
        const home = yield* registry([{ kind: "greet" }], refused);
        const errors = [
          yield* Effect.flip(previewRegister(greeting)),
          yield* Effect.flip(previewRegister(home, "lab-1", { layout: true })),
        ];
        errors.forEach((error) => {
          expect(error).toMatchObject({
            code: "transport_failed",
            message: expect.stringMatching(/never trusts one on first use/u),
            retryable: false,
          });
          expect(JSON.stringify(error)).not.toContain("ED25519");
        });
        expect(home.scripts).toHaveLength(1);
        expect(yield* greeting.store.list(true)).toEqual([]);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "refuses a bridge that speaks another protocol and a profile other than the one asked",
    () =>
      Effect.gen(function* () {
        const other = yield* registry([
          { kind: "greet", protocol: "maia.node.stdio/v2" },
        ]);
        expect(yield* Effect.flip(previewRegister(other))).toMatchObject({
          code: "transport_failed",
          message: `${LAUNCHER} on ${HOST} does not greet as a Maia Node this version reads.`,
        });
        const context = yield* registry([{ kind: "greet", profile: "lab" }]);
        expect(
          yield* codeOf(
            previewRegister(context, "lab-1", { profile: "default" }),
          ),
        ).toBe("profile_mismatch");
        expect(
          yield* codeOf(previewRegister(context, "lab-1", { profile: "lab" })),
        ).toBe("succeeded");
      }).pipe(Effect.scoped),
  );

  it.effect(
    "refuses a name in use and a Node another name holds, before any ssh",
    () =>
      Effect.gen(function* () {
        const context = yield* registry([{ kind: "greet" }]);
        yield* registered(context);
        const greetings = context.spawned.length;
        expect(yield* codeOf(previewRegister(context, "lab-1"))).toBe(
          "storage_conflict",
        );
        expect(yield* Effect.flip(previewRegister(context, "lab-2"))).toEqual(
          expect.objectContaining({
            code: "node_already_registered",
            message: expect.stringMatching(/^lab-1 already reaches the Node/u),
          }),
        );
        expect(context.spawned).toHaveLength(greetings);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "never lets an install and a register reach one Node under two names",
    () =>
      Effect.gen(function* () {
        const context = yield* registry([{ kind: "greet" }]);
        const { actorId, input, issued } = yield* previewInstall(
          context,
          "vps",
          "command_install_1",
        );
        yield* context.store.confirmInstall({
          actorId,
          request: {
            method: "node.remote.install.confirm",
            parameters: {
              ...input,
              inputDigest: issued.inputDigest,
              planDigest: PLAN_DIGEST,
              proof: issued.proof,
            },
          },
        });
        expect(
          yield* codeOf(previewRegister(context, "lab-1", { layout: true })),
        ).toBe("node_already_registered");
        expect(yield* context.store.list(false)).toHaveLength(1);
        // The other way round: an install refuses the Node a register holds.
        const other = yield* registry([{ kind: "greet" }]);
        yield* registered(other, "lab-1", { layout: true });
        expect(
          yield* codeOf(previewInstall(other, "vps", "command_install_2")),
        ).toBe("node_already_registered");
      }).pipe(Effect.scoped),
  );

  it.effect(
    "refuses to apply when another Node greets than the one previewed",
    () =>
      Effect.gen(function* () {
        const context = yield* registry([
          { kind: "greet" },
          { instanceId: "instance_lab_1_restarted", kind: "greet" },
        ]);
        const preview = yield* previewRegister(context);
        expect(yield* codeOf(context.run(confirmOf(preview)))).toBe(
          "node_changed",
        );
        expect(yield* context.store.list(true)).toEqual([]);
      }).pipe(Effect.scoped),
  );

  it.effect("refuses a confirmation after its preview expired", () =>
    Effect.gen(function* () {
      const context = yield* registry([{ kind: "greet" }]);
      const preview = yield* previewRegister(context);
      yield* TestClock.adjust("121 seconds");
      const greetings = context.spawned.length;
      expect(yield* codeOf(context.run(confirmOf(preview)))).toBe(
        "storage_conflict",
      );
      expect(context.spawned).toHaveLength(greetings);
    }).pipe(Effect.scoped),
  );
});

describe("a registered Node", () => {
  it.effect(
    "is forgotten by remove without a job on its host, and refuses purge and an install over it",
    () =>
      Effect.gen(function* () {
        const context = yield* registry([{ kind: "greet" }]);
        yield* registered(context);
        const greetings = context.spawned.length;
        const removal = { commandId: "command_remove_1", name: "lab-1" };
        expect(
          yield* codeOf(
            context.run({
              method: "node.remote.remove.preview",
              parameters: { ...removal, expectedRevision: "1", purge: true },
            }),
          ),
        ).toBe("storage_conflict");
        expect(
          yield* codeOf(previewInstall(context, "lab-1", "command_install_1")),
        ).toBe("storage_conflict");
        const preview = yield* context.run({
          method: "node.remote.remove.preview",
          parameters: { ...removal, expectedRevision: "1", purge: false },
        });
        expect(preview).toMatchObject({ origin: "registered" });
        expect(preview).not.toHaveProperty("root");
        const { inputDigest, proof } = preview as {
          readonly inputDigest: string;
          readonly proof: string;
        };
        const removed = yield* context.run({
          method: "node.remote.remove.confirm",
          parameters: {
            ...removal,
            expectedRevision: "1",
            inputDigest,
            proof,
            purge: false,
          },
        });
        expect(removed).toMatchObject({
          delivery: "new",
          node: { name: "lab-1", state: "removed" },
        });
        expect(context.spawned).toHaveLength(greetings);
        expect(yield* context.store.list(false)).toEqual([]);
        expect(
          yield* codeOf(
            registered(context, "lab-1", { commandId: "command_again" }),
          ),
        ).toBe("succeeded");
      }).pipe(Effect.scoped),
  );
});
