import { createHash, randomBytes } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  rmdir,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { it } from "@effect/vitest";
import {
  Context,
  Deferred,
  Effect,
  Layer,
  Ref,
  Schedule,
  Stream,
} from "effect";
import { afterAll, beforeAll, expect } from "vitest";

import {
  BUILD_TIMEOUT_MILLISECONDS,
  buildHelper,
  type BuiltHelper,
  describeHost,
} from "../../../../../testing/linux-native-host.js";
import type { NodeRuntimeError } from "../../../../errors/index.js";
import type { RegisteredProcessResourceLaunchRequest } from "../../contract/index.js";
import type { DarwinVouchedTargetExpectation } from "../../launch/index.js";
import {
  CGROUP_ROOT,
  delegationParent,
  makePosixNativeProcessHostBootstrap,
  NativeProcessHostAdapter,
  nativeProcessHostAdapterLayer,
  type NativeProcessHostAdapterService,
  type NativeProcessHostPrepared,
} from "../index.js";

/**
 * The real Linux helper, started by the posix bootstrap with no stand-in. The
 * Node of a Terminal launches it under a lease, hands the helper its tree with
 * `lease.keep` and closes the scope that holds the Terminal, as a Node that
 * shuts down does. A second adoption must find the same shell still running,
 * which holds when the scope close leaves the helper alone.
 */

const TIMEOUT_MILLISECONDS = 60_000;
const SHELL = "/usr/bin/bash";
const WAIT = "30 seconds";

let helper: BuiltHelper;
const homes: string[] = [];

beforeAll(async () => {
  helper = await buildHelper();
}, BUILD_TIMEOUT_MILLISECONDS);

afterAll(async () => {
  await Promise.all(
    [helper.root, ...homes].map((root) =>
      rm(root, { force: true, recursive: true }),
    ),
  );
});

/** A login-less interactive shell that prints a numbered line and its pid, over and over. */
const terminalRequest =
  async (): Promise<RegisteredProcessResourceLaunchRequest> => {
    const home = await mkdtemp(join(tmpdir(), "maia-keep-"));
    homes.push(home);
    return {
      arguments_: ["--noprofile", "--norc", "-i"],
      environment: {
        ["HOME"]: home,
        ["PATH"]: "/usr/bin:/bin",
        ["PROMPT_COMMAND"]:
          'while :; do N=$((N+1)); echo "tick-$N pid-$$"; sleep 0.2; done',
        ["TERM"]: "dumb",
      },
      executable: SHELL,
      interactiveTerminal: {
        columns: 80,
        generation: 1,
        nativeOperationSequence: 1,
        rows: 24,
        terminalId: "terminal_keep",
      },
      limits: {
        maximumCpuTimeMilliseconds: 60_000,
        maximumMemoryBytes: 512 * 1024 * 1024,
        maximumProcessCount: 16,
        maximumWallTimeMilliseconds: 120_000,
      },
      owner: {
        kind: "interactive-terminal",
        terminalId: "terminal_keep",
        workspaceId: "workspace_keep",
      },
      selectedTier: "local_user_interactive_terminal",
      standardInput: "pipe",
      streamLimits: {
        maximumDataChunkBytes: 32 * 1024,
        maximumPendingInputBytes: 64 * 1024,
        maximumPendingOutputBytes: 256 * 1024,
      },
      workingDirectory: home,
    };
  };

/** The login shell the Node pins for a Terminal, by its digest. */
const terminalTarget = async (): Promise<DarwinVouchedTargetExpectation> => ({
  adapter: "terminal",
  adapterVersion: "login-shell-v1",
  executablePath: SHELL,
  ownerKinds: ["interactive-terminal"],
  sandboxPolicyRevision: "local-user-interactive-terminal-v1",
  sha256: createHash("sha256")
    .update(await readFile(SHELL))
    .digest("hex"),
  vouchPolicyRevision: "adr-009-e2-v1",
});

const ticks = (text: string): readonly number[] =>
  [...text.matchAll(/tick-(\d+) pid-\d+/g)].map((match) => Number(match[1]));

/** Whether the ticks count up from 1 with no hole and no repeat: the helper replayed its tail from its first frame. */
const countsFromOne = (text: string): boolean =>
  ticks(text).every((tick, index) => tick === index + 1);

/** The shells that printed whole lines, by pid. A Terminal ends a line with a carriage return and a line feed. */
const pids = (text: string): ReadonlySet<string> =>
  new Set(
    [...text.matchAll(/tick-\d+ pid-(\d+)\r?\n/g)].flatMap((match) =>
      match[1] === undefined ? [] : [match[1]],
    ),
  );

/** The Node reads the Terminal until its output shows what it waits for. */
const readUntil = (
  stream: Stream.Stream<Uint8Array, NodeRuntimeError>,
  seen: Ref.Ref<string>,
  done: (text: string) => boolean,
) =>
  stream.pipe(
    Stream.tap((chunk) =>
      Ref.update(seen, (text) => text + Buffer.from(chunk).toString("utf8")),
    ),
    Stream.takeUntilEffect(() => Effect.map(Ref.get(seen), done)),
    Stream.runDrain,
    Effect.timeout(WAIT),
  );

const stateOf = async (pid: number): Promise<string | undefined> => {
  try {
    const stat = await readFile(`/proc/${String(pid)}/stat`, "utf8");
    return stat.slice(stat.lastIndexOf(")") + 2).split(" ")[0];
  } catch {
    return undefined;
  }
};

/** The adapter of a Node over the real helper. */
const startAdapter = Effect.gen(function* () {
  const targets = [yield* Effect.promise(terminalTarget)];
  return Context.get(
    yield* Layer.build(
      nativeProcessHostAdapterLayer({
        artifact: {
          basename: helper.identity.basename,
          nodeExecutablePath: helper.nodeExecutablePath,
          protocolVersion: helper.identity.protocolVersion,
          sha256: helper.identity.sha256,
          targetTriple: helper.identity.targetTriple,
        },
        bootstrap: makePosixNativeProcessHostBootstrap({ targets }),
      }),
    ),
    NativeProcessHostAdapter,
  );
});

/**
 * The first Node launches the Terminal under a lease, reads its output until the
 * second tick, hands the tree to the helper with `lease.keep` and closes the
 * scope that holds it, as a Node that shuts down does.
 */
const launchAndKeep = (input: {
  readonly adapter: NativeProcessHostAdapterService;
  readonly before: Ref.Ref<string>;
  readonly request: RegisteredProcessResourceLaunchRequest;
  readonly token: Buffer;
}) =>
  Effect.scoped(
    Effect.gen(function* () {
      const answered = yield* Deferred.make<NativeProcessHostPrepared>();
      const process_ = yield* input.adapter.launch({
        lease: { milliseconds: 60_000, token: input.token },
        registerPrepared: (prepared) =>
          Deferred.succeed(answered, prepared).pipe(
            Effect.as({ treeId: "process_keep" }),
          ),
        request: input.request,
        targetTriple: "linux-x64",
      });
      yield* readUntil(process_.standardOutput, input.before, (text) =>
        ticks(text).includes(2),
      );
      const lease = process_.lease;
      if (lease === undefined) {
        return yield* Effect.die("The launch granted no lease.");
      }
      yield* lease.keep;
      return {
        nonce: lease.nonce,
        prepared: yield* Deferred.await(answered),
      };
    }),
  );

/** Whether the process has ended, or lingers as a zombie, within `attempts` tenths of a second. */
const goneWithin = (pid: number, attempts: number): Effect.Effect<boolean> =>
  Effect.promise(() => stateOf(pid)).pipe(
    Effect.flatMap((state) =>
      state === undefined || state === "Z"
        ? Effect.void
        : Effect.fail("alive" as const),
    ),
    Effect.retry({ schedule: Schedule.spaced("100 millis"), times: attempts }),
    Effect.as(true),
    Effect.orElseSucceed(() => false),
  );

/**
 * A stand-in for a helper unit: a cgroup beside the test's own, as a service
 * manager makes for the unit, with the `holder` subgroup a helper joins.
 */
const makeHelperUnitStandIn = async (): Promise<string> => {
  const parent = delegationParent(await readFile("/proc/self/cgroup", "utf8"));
  if (parent === undefined) {
    throw new TypeError("The test runs outside a delegated cgroup.");
  }
  await writeFile(
    `${CGROUP_ROOT}${parent}/cgroup.subtree_control`,
    "+cpu +memory +pids",
  );
  const unit = `${parent}/maia-placed-${randomBytes(4).toString("hex")}`;
  await mkdir(`${CGROUP_ROOT}${unit}/holder`, { recursive: true });
  return unit;
};

/** Removes the stand-in once its helper and trees have gone, which takes a moment. */
const removeHelperUnitStandIn = (unit: string) =>
  Effect.tryPromise({
    catch: (error) => error,
    try: async () => {
      await rmdir(`${CGROUP_ROOT}${unit}/holder`);
      await rmdir(`${CGROUP_ROOT}${unit}`);
    },
  }).pipe(
    Effect.retry({ schedule: Schedule.spaced("100 millis"), times: 50 }),
    Effect.ignore,
  );

describeHost("A Terminal kept by its helper when its Node shuts down", () => {
  it.live(
    "runs in the cgroup its helper was given, beside the helper",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const unit = yield* Effect.acquireRelease(
            Effect.promise(makeHelperUnitStandIn),
            removeHelperUnitStandIn,
          );
          const adapter = yield* startAdapter;
          const request = yield* Effect.promise(terminalRequest);
          const seen = yield* Ref.make("");
          const membership = yield* Effect.scoped(
            Effect.gen(function* () {
              const process_ = yield* adapter.launch({
                placement: `${unit}/holder`,
                registerPrepared: () =>
                  Effect.succeed({ treeId: "process_placed" }),
                request,
                targetTriple: "linux-x64",
              });
              yield* readUntil(process_.standardOutput, seen, (text) =>
                ticks(text).includes(1),
              );
              const shell = /tick-1 pid-(\d+)/.exec(yield* Ref.get(seen))?.[1];
              return yield* Effect.promise(() =>
                readFile(`/proc/${String(shell)}/cgroup`, "utf8"),
              );
            }),
          );
          expect(membership.startsWith(`0::${unit}/maia-tree-`)).toBe(true);
        }),
      ),
    TIMEOUT_MILLISECONDS,
  );

  it.live(
    "survives the close of the scope that holds it and is adopted with the same shell",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const adapter = yield* startAdapter;
          const request = yield* Effect.promise(terminalRequest);
          const token = randomBytes(32);
          const before = yield* Ref.make("");
          const kept = yield* launchAndKeep({
            adapter,
            before,
            request,
            token,
          });

          const text = yield* Ref.get(before);
          const shell = Number(/tick-1 pid-(\d+)/.exec(text)?.[1]);
          const stillThere = yield* Effect.promise(() => stateOf(shell));
          expect(stillThere === undefined || stillThere === "Z").toBe(false);

          const adopted = yield* adapter.adopt({
            nonce: kept.nonce,
            prepared: kept.prepared,
            registerPrepared: () =>
              Effect.succeed({ treeId: "process_adopted" }),
            request,
            token,
          });
          const after = yield* Ref.make("");
          yield* readUntil(
            adopted.standardOutput,
            after,
            (output) => ticks(output).length >= 2,
          );
          const control = adopted.terminalControl;
          if (control === undefined) {
            return yield* Effect.die("The adopted Terminal has no control.");
          }
          const closed = yield* control.close({
            generation: 1,
            nativeOperationSequence: 2,
            terminalId: request.interactiveTerminal?.terminalId ?? "",
          });
          const exited = yield* adopted.exit.pipe(Effect.timeout(WAIT));
          expect({
            closeProof: closed.cleanup.state,
            exit: exited.state,
            firstFrameIndex: adopted.firstFrameIndex,
            replaysFromTheFirstFrame: countsFromOne(yield* Ref.get(after)),
            sameShell: pids(`${text}${yield* Ref.get(after)}`).size,
          }).toEqual({
            closeProof: "clean",
            exit: "exited",
            firstFrameIndex: 0n,
            replaysFromTheFirstFrame: true,
            sameShell: 1,
          });
        }),
      ),
    TIMEOUT_MILLISECONDS,
  );

  it.live(
    "ends the tree of an adopted Terminal its holder does not keep, when the scope that holds it closes",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const adapter = yield* startAdapter;
          const request = yield* Effect.promise(terminalRequest);
          const token = randomBytes(32);
          const before = yield* Ref.make("");
          const kept = yield* launchAndKeep({
            adapter,
            before,
            request,
            token,
          });
          const shell = Number(
            /tick-1 pid-(\d+)/.exec(yield* Ref.get(before))?.[1],
          );
          const adoption = {
            nonce: kept.nonce,
            prepared: kept.prepared,
            registerPrepared: () =>
              Effect.succeed({ treeId: "process_adopted" }),
            request,
            token,
          };

          const after = yield* Ref.make("");
          yield* Effect.scoped(
            Effect.gen(function* () {
              const adopted = yield* adapter.adopt(adoption);
              yield* readUntil(
                adopted.standardOutput,
                after,
                (output) => ticks(output).length > 0,
              );
            }),
          );

          const shellEnded = yield* goneWithin(shell, 50);
          const adoptedAgain = yield* Effect.flip(adapter.adopt(adoption)).pipe(
            Effect.scoped,
            Effect.map((error) => error.code),
          );
          expect({ adoptedAgain, shellEnded }).toEqual({
            adoptedAgain: "transport_failed",
            shellEnded: true,
          });
        }),
      ),
    TIMEOUT_MILLISECONDS,
  );
});
