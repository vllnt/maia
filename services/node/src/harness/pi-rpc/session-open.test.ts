import { type ChildProcess, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { NodeStream } from "@effect/platform-node-shared";
import { Effect, Option, Stream } from "effect";
import { afterEach, describe, expect, it } from "vitest";

import {
  buildPiRpcLaunchPlan,
  type PiRpcFailure,
  piRpcFailure,
  type PiRpcLaunchPlan,
  type PiRpcProcess,
  type PiRpcProcessExit,
} from "./contract/index.js";
import { acquirePiRpcConversation } from "./runtime-probe/index.js";
import { resolveBundledPiRpcArtifact } from "./session-open.js";
import { writePiRpcSettingsFile } from "./settings-file.js";

const roots = new Set<string>();
const children = new Set<ChildProcess>();

afterEach(async () => {
  children.forEach((child) => {
    child.kill("SIGTERM");
  });
  children.clear();
  await Promise.all(
    [...roots].map(async (root) => rm(root, { force: true, recursive: true })),
  );
  roots.clear();
});

const processFailure = (message: string): PiRpcFailure =>
  piRpcFailure("transport_failed", message);

const makeProcess = (child: ChildProcess): PiRpcProcess => {
  children.add(child);
  const input = child.stdin;
  const output = child.stdout;
  const error = child.stderr;
  if (!input || !output || !error) {
    throw new TypeError("The Pi RPC child is missing a stdio pipe.");
  }
  return {
    exit: Effect.tryPromise({
      catch: () => processFailure("The Pi RPC child exit failed."),
      try: () =>
        new Promise<PiRpcProcessExit>((resolve, reject) => {
          child.once("error", reject);
          child.once("exit", (code, signal) => {
            resolve({ code, signal });
          });
        }),
    }),
    shutdown: Effect.sync(() => {
      child.kill("SIGTERM");
    }),
    standardError: NodeStream.fromReadable<Uint8Array, PiRpcFailure>({
      evaluate: () => error,
      onError: () => processFailure("The Pi RPC stderr failed."),
    }),
    standardInput: {
      write: (bytes) =>
        Effect.callback<true, PiRpcFailure>((resume) => {
          input.write(bytes, (writeError) => {
            resume(
              writeError
                ? Effect.fail(processFailure("The Pi RPC stdin write failed."))
                : Effect.succeed(true),
            );
          });
        }).pipe(Effect.asVoid),
    },
    standardOutput: NodeStream.fromReadable<Uint8Array, PiRpcFailure>({
      evaluate: () => output,
      onError: () => processFailure("The Pi RPC stdout failed."),
    }),
  };
};

const preparePlanTree = async (plan: PiRpcLaunchPlan): Promise<void> => {
  const paths = [
    dirname(dirname(dirname(plan.sessionDirectory))),
    dirname(dirname(plan.sessionDirectory)),
    dirname(plan.sessionDirectory),
    plan.agentDirectory,
    plan.homeDirectory,
    plan.sessionDirectory,
    plan.temporaryDirectory,
  ];
  await paths.reduce(async (previous, path) => {
    await previous;
    await mkdir(path, { mode: 0o700, recursive: true });
    await chmod(path, 0o700);
  }, Promise.resolve());
};

type PiRpcCommandsResponse = {
  readonly data: {
    readonly commands: readonly {
      readonly name: string;
      readonly sourceInfo?: { readonly path?: string };
    }[];
  };
  readonly id: string;
};

const isCommandsResponse = (value: unknown): value is PiRpcCommandsResponse =>
  typeof value === "object" &&
  value !== null &&
  (value as { readonly id?: unknown }).id === "maia-extension-commands";

// Lists the slash commands Pi's extensions registered, which is how a loaded
// built-in extension (`/mcp`, `/llama`) shows on the RPC surface.
const listExtensionCommands = (
  plan: PiRpcLaunchPlan,
  arguments_: readonly string[],
) =>
  Effect.gen(function* () {
    const rpc = makeProcess(
      spawn(plan.executable, [...arguments_], {
        cwd: plan.workingDirectory,
        env: { ...plan.environment },
        stdio: ["pipe", "pipe", "pipe"],
      }),
    );
    yield* rpc.standardError.pipe(Stream.runDrain, Effect.forkScoped);
    yield* rpc.standardInput.write(
      new TextEncoder().encode(
        `${JSON.stringify({ id: "maia-extension-commands", type: "get_commands" })}\n`,
      ),
    );
    const response = yield* rpc.standardOutput.pipe(
      Stream.decodeText,
      Stream.splitLines,
      Stream.map((line): unknown => JSON.parse(line)),
      Stream.filter(isCommandsResponse),
      Stream.runHead,
    );
    yield* rpc.shutdown;
    return Option.getOrThrow(response).data.commands.map(
      ({ name, sourceInfo }) => `${sourceInfo?.path ?? "unknown"} /${name}`,
    );
  }).pipe(Effect.scoped, Effect.timeout("15 seconds"));

// A working directory that asks Pi to enable every built-in, as a cloned
// repository could. Pi ignores these settings in every row below because
// the launch's `--no-approve` keeps the project untrusted.
const poisonProjectSettings = async (workingDirectory: string) => {
  await mkdir(join(workingDirectory, ".pi"), { mode: 0o700 });
  await writeFile(
    join(workingDirectory, ".pi", "settings.json"),
    JSON.stringify({
      defaultTools: ["+codemode", "+tool_search"],
      extensions: [
        "+builtin:codemode",
        "+builtin:llama.cpp",
        "+builtin:mcp",
        "+builtin:tool-search",
      ],
    }),
  );
};

describe("bundled Pi RPC session artifact", () => {
  it("resolves official Pi 1.0.0 from the Agent package closure", () => {
    const artifact = resolveBundledPiRpcArtifact();
    expect(artifact.packageName).toBe("@earendil-works/pi-coding-agent");
    expect(artifact.packageVersion).toBe("1.0.0");
    expect(artifact.entryPath.endsWith("/dist/bundle/cli.js")).toBe(true);
    expect(artifact.interpreterVersion).toBe("24.22.1");
  });

  it("handshakes official Pi --mode rpc without a model turn", async () => {
    const root = await mkdtemp(join(tmpdir(), "maia-pi-rpc-live-"));
    roots.add(root);
    await chmod(root, 0o700);
    const artifact = resolveBundledPiRpcArtifact();
    const sessionId = "session_live_handshake";
    const sessionFile = join(
      root,
      "harness",
      "pi-rpc",
      sessionId,
      "sessions",
      `${sessionId}.jsonl`,
    );
    const plan = buildPiRpcLaunchPlan({
      activation: { kind: "fresh", sessionFile, sessionId },
      artifact,
      nodePrivateRoot: root,
      workingDirectory: root,
    });
    await preparePlanTree(plan);
    await writeFile(sessionFile, "", { mode: 0o600 });
    const child = spawn(plan.executable, [...plan.arguments_], {
      cwd: plan.workingDirectory,
      env: { ...plan.environment },
      stdio: ["pipe", "pipe", "pipe"],
    });
    const state = await Effect.runPromise(
      Effect.scoped(
        acquirePiRpcConversation(makeProcess(child), plan).pipe(
          Effect.flatMap((conversation) => conversation.getState),
          Effect.timeout("15 seconds"),
        ),
      ),
    );
    expect(state.sessionFile).toBe(sessionFile);
    expect(state.sessionId.length).toBeGreaterThan(0);
    expect(state.sessionId).not.toBe(sessionId);
    expect(state.isStreaming).toBe(false);
    expect(state.autoCompactionEnabled).toBe(false);
    expect(
      existsSync(join(plan.temporaryDirectory, "node-compile-cache")),
    ).toBe(false);
  });

  // `--no-extensions` alone keeps Pi's built-ins off, and so does the
  // settings file while `--no-approve` keeps the project untrusted. The first
  // row shows that the probe sees them when neither guard is present.
  it.each([
    {
      expected: ["builtin:llama.cpp /llama", "builtin:mcp /mcp"],
      noExtensionsFlag: false,
      settingsFile: false,
    },
    { expected: [], noExtensionsFlag: true, settingsFile: false },
    { expected: [], noExtensionsFlag: false, settingsFile: true },
    { expected: [], noExtensionsFlag: true, settingsFile: true },
  ])(
    "lists Pi built-in extension commands $expected with --no-extensions $noExtensionsFlag and the settings file $settingsFile",
    async ({ expected, noExtensionsFlag, settingsFile }) => {
      const root = await mkdtemp(join(tmpdir(), "maia-pi-rpc-builtins-"));
      roots.add(root);
      await chmod(root, 0o700);
      const sessionId = "session_builtin_extensions";
      const plan = buildPiRpcLaunchPlan({
        activation: { kind: "fresh", sessionId },
        artifact: resolveBundledPiRpcArtifact(),
        nodePrivateRoot: root,
        workingDirectory: root,
      });
      await preparePlanTree(plan);
      await poisonProjectSettings(plan.workingDirectory);
      if (settingsFile) {
        await Effect.runPromise(writePiRpcSettingsFile(plan.agentDirectory));
      }
      const arguments_ = noExtensionsFlag
        ? plan.arguments_
        : plan.arguments_.filter((value) => value !== "--no-extensions");

      const commands = await Effect.runPromise(
        listExtensionCommands(plan, arguments_),
      );

      expect(plan.arguments_).toContain("--no-extensions");
      expect(commands).toEqual(expected);
    },
  );
});
