import { createHash, randomBytes } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { it } from "@effect/vitest";
import {
  Context,
  Deferred,
  Effect,
  Fiber,
  Layer,
  Option,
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
  makePosixNativeProcessHostBootstrap,
  NativeProcessHostAdapter,
  nativeProcessHostAdapterLayer,
  type NativeProcessHostBootstrap,
  type NativeProcessHostPrepared,
} from "../index.js";
import {
  decodeProcessHostMessage,
  encodeProcessHostMessage,
  PROCESS_HOST_FRAME_HEADER_BYTES,
  PROCESS_HOST_MAX_PAYLOAD_BYTES,
  ProcessHostFrameParser,
  type ProcessHostMessage,
  processHostMessageType,
} from "../protocol/index.js";

import { attachNativeProcessHost } from "./attach.js";

/**
 * The real Linux helper, started the way the Node starts a Terminal and given a
 * lease. The test plays the Node that loses its control connection: it closes
 * the helper's control input and never lets the adapter end the helper, which
 * is what a Node that dies leaves behind. Then a second connection attaches
 * with the lease token, as a Node that starts again does.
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

/** What the test keeps of the helper's transport: the way to cut its control input. */
type Cut = {
  readonly closeInput: Effect.Effect<void>;
  readonly exit: Effect.Effect<unknown, NodeRuntimeError>;
  readonly nonce: Buffer;
};

/** The LAUNCH frame's header carries the nonce that every later frame repeats. */
const NONCE_OFFSET = 16;
const NONCE_BYTES = 32;

const keepingTheHelper = (
  inner: NativeProcessHostBootstrap,
  cut: Ref.Ref<Option.Option<Cut>>,
): NativeProcessHostBootstrap => ({
  open: (artifact, request, authorization) =>
    inner.open(artifact, request, authorization).pipe(
      Effect.map((transport) => ({
        ...transport,
        // The adapter never ends the helper; the test alone cuts its control input.
        abortHelper: Effect.void,
        write: (bytes: Uint8Array) =>
          transport.write(bytes).pipe(
            Effect.tap(() =>
              Ref.update(cut, (kept) =>
                Option.orElseSome(kept, () => ({
                  closeInput: transport.closeInput,
                  exit: transport.exit,
                  nonce: Buffer.from(
                    bytes.subarray(NONCE_OFFSET, NONCE_OFFSET + NONCE_BYTES),
                  ),
                })),
              ),
            ),
          ),
      })),
    ),
});

/** A login-less interactive shell that never reaches its prompt: it prints a numbered line and its pid, over and over. */
const terminalRequest =
  async (): Promise<RegisteredProcessResourceLaunchRequest> => {
    const home = await mkdtemp(join(tmpdir(), "maia-attach-"));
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
        terminalId: "terminal_attach",
      },
      limits: {
        maximumCpuTimeMilliseconds: 60_000,
        maximumMemoryBytes: 512 * 1024 * 1024,
        maximumProcessCount: 16,
        maximumWallTimeMilliseconds: 120_000,
      },
      owner: {
        kind: "interactive-terminal",
        terminalId: "terminal_attach",
        workspaceId: "workspace_attach",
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

/** The adapter over the real helper, and the way back to the transport it opened. */
const hostWithLease = (milliseconds: number) =>
  Effect.gen(function* () {
    const cut = yield* Ref.make(Option.none<Cut>());
    const targets = [yield* Effect.promise(terminalTarget)];
    const layer = nativeProcessHostAdapterLayer({
      artifact: {
        basename: helper.identity.basename,
        nodeExecutablePath: helper.nodeExecutablePath,
        protocolVersion: helper.identity.protocolVersion,
        sha256: helper.identity.sha256,
        targetTriple: helper.identity.targetTriple,
      },
      bootstrap: keepingTheHelper(
        makePosixNativeProcessHostBootstrap({ targets }),
        cut,
      ),
    });
    const adapter = Context.get(
      yield* Layer.build(layer),
      NativeProcessHostAdapter,
    );
    const token = randomBytes(32);
    const request = yield* Effect.promise(terminalRequest);
    const answered = yield* Deferred.make<NativeProcessHostPrepared>();
    const process_ = yield* adapter.launch({
      lease: { milliseconds, token },
      registerPrepared: (prepared) =>
        Deferred.succeed(answered, prepared).pipe(
          Effect.as({ treeId: "process_attach" }),
        ),
      request,
      targetTriple: "linux-x64",
    });
    const prepared = yield* Deferred.await(answered);
    return { adapter, cut, prepared, process_, request, token };
  });

/** What a Node that starts again keeps of the launch, and counts what it registers. */
const adoptionOf = (
  launched: {
    readonly prepared: NativeProcessHostPrepared;
    readonly request: RegisteredProcessResourceLaunchRequest;
    readonly token: Buffer;
  },
  nonce: Buffer,
) =>
  Effect.gen(function* () {
    const registrations = yield* Ref.make(0);
    return {
      adoption: {
        nonce,
        prepared: launched.prepared,
        registerPrepared: () =>
          Ref.update(registrations, (count) => count + 1).pipe(
            Effect.as({ treeId: "process_adopted" }),
          ),
        request: launched.request,
        token: launched.token,
      },
      registrations,
    };
  });

const ticks = (text: string): readonly number[] =>
  [...text.matchAll(/tick-(\d+) pid-\d+/g)].map((match) => Number(match[1]));

/** Whether the ticks count up from 1 with no hole and no repeat: the helper replayed its tail from its first frame. */
const countsFromOne = (text: string): boolean =>
  ticks(text).every((tick, index) => tick === index + 1);

/** The shells that printed the lines, by pid: whole lines alone count, and a Terminal ends a line with a carriage return and a line feed. */
const pids = (text: string): ReadonlySet<string> =>
  new Set(
    [...text.matchAll(/tick-\d+ pid-(\d+)\r?\n/g)].flatMap((match) =>
      match[1] === undefined ? [] : [match[1]],
    ),
  );

/** The Node reads the Terminal until its output shows the line. */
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

const failureOf = <TValue, TContext>(
  effect: Effect.Effect<TValue, NodeRuntimeError, TContext>,
) => Effect.map(Effect.flip(effect), (error) => error.code);

/** The transport the adapter opened, kept by `keepingTheHelper`. */
const keptCut = (cut: Ref.Ref<Option.Option<Cut>>) =>
  Effect.flatMap(Ref.get(cut), (kept) =>
    Option.isNone(kept)
      ? Effect.die("The helper's control connection was never opened.")
      : Effect.succeed(kept.value),
  );

/** The helper's frames as they arrive, decoded one by one. */
const collectMessages = (
  stream: Stream.Stream<Uint8Array, NodeRuntimeError>,
  messages: Ref.Ref<readonly ProcessHostMessage[]>,
) => {
  const parser = new ProcessHostFrameParser(
    PROCESS_HOST_FRAME_HEADER_BYTES + PROCESS_HOST_MAX_PAYLOAD_BYTES,
  );
  return stream.pipe(
    Stream.runForEach((chunk) =>
      Effect.sync(() =>
        parser
          .push(chunk)
          .map((frame) => decodeProcessHostMessage(frame).message),
      ).pipe(
        Effect.flatMap((decoded) =>
          Ref.update(messages, (kept) => [...kept, ...decoded]),
        ),
      ),
    ),
  );
};

const stdoutText = (messages: readonly ProcessHostMessage[]): string =>
  messages
    .flatMap((message) =>
      message.type === processHostMessageType.stdoutData
        ? [Buffer.from(message.body).toString("utf8")]
        : [],
    )
    .join("");

const stateOf = async (pid: number): Promise<string | undefined> => {
  try {
    const stat = await readFile(`/proc/${String(pid)}/stat`, "utf8");
    return stat.slice(stat.lastIndexOf(")") + 2).split(" ")[0];
  } catch {
    return undefined;
  }
};

describeHost(
  "A Terminal that outlives its Node, through the real process host",
  () => {
    it.live(
      "keeps its tree when the control connection closes and attaches again with the lease token",
      () =>
        Effect.scoped(
          Effect.gen(function* () {
            const { cut, process_, token } = yield* hostWithLease(60_000);
            const before = yield* Ref.make("");
            yield* readUntil(process_.standardOutput, before, (text) =>
              ticks(text).includes(2),
            );
            const { closeInput, nonce } = yield* keptCut(cut);
            yield* closeInput;

            // A wrong token finds no listener, and the helper answers a wrong nonce by closing.
            const refused = yield* Effect.all([
              failureOf(
                attachNativeProcessHost({ nonce, token: randomBytes(32) }),
              ),
              failureOf(
                attachNativeProcessHost({ nonce: randomBytes(32), token }),
              ),
            ]);
            expect(refused).toEqual(["transport_failed", "transport_failed"]);

            // The right pair attaches, after the refusals, to the same shell.
            const attachment = yield* attachNativeProcessHost({ nonce, token });
            const seenBefore = Math.max(...ticks(yield* Ref.get(before)));
            const messages = yield* Ref.make<readonly ProcessHostMessage[]>([]);
            const reading = yield* Effect.forkChild(
              collectMessages(attachment.read, messages),
            );
            yield* Ref.get(messages).pipe(
              Effect.map((kept) =>
                ticks(stdoutText(kept)).some((tick) => tick > seenBefore),
              ),
              Effect.repeat({
                schedule: Schedule.spaced("100 millis"),
                until: (continued) => continued,
              }),
              Effect.timeout(WAIT),
            );
            yield* attachment.write(
              encodeProcessHostMessage(nonce, {
                body: "manual",
                type: processHostMessageType.terminate,
              }),
            );
            yield* Fiber.join(reading).pipe(Effect.timeout(WAIT));

            const received = yield* Ref.get(messages);
            const output = stdoutText(received);
            expect({
              continuedAfterTheCut: Math.max(...ticks(output)) > seenBefore,
              earlierBytesCounted: attachment.offsets.stdoutBytes > 0n,
              endedWithExit: received.some(
                (message) => message.type === processHostMessageType.exit,
              ),
              firstFrameIndex: attachment.firstFrameIndex,
              replaysFromTheFirstFrame: countsFromOne(output),
            }).toEqual({
              continuedAfterTheCut: true,
              earlierBytesCounted: true,
              endedWithExit: true,
              firstFrameIndex: 0n,
              replaysFromTheFirstFrame: true,
            });
          }),
        ),
      TIMEOUT_MILLISECONDS,
    );

    it.live(
      "ends the tree when the lease runs out, and refuses the token afterwards",
      () =>
        Effect.scoped(
          Effect.gen(function* () {
            const launched = yield* hostWithLease(2000);
            const { adapter, cut, process_, token } = launched;
            const before = yield* Ref.make("");
            yield* readUntil(process_.standardOutput, before, (text) =>
              /tick-1 pid-\d+/.test(text),
            );
            const shell = Number(
              /tick-1 pid-(\d+)/.exec(yield* Ref.get(before))?.[1],
            );
            const { closeInput, exit, nonce } = yield* keptCut(cut);
            expect(yield* Effect.promise(() => stateOf(shell))).not.toBe(
              undefined,
            );
            yield* closeInput;
            // The lease holds the tree: the helper is still there right after the cut.
            const endedAtOnce = yield* exit.pipe(
              Effect.timeoutOption("500 millis"),
              Effect.map(Option.isSome),
            );
            expect(endedAtOnce).toBe(false);
            // The helper ends with its tree once the lease is over.
            yield* exit.pipe(Effect.timeout(WAIT));
            const left = yield* Effect.promise(() => stateOf(shell));
            expect(left === undefined || left === "Z").toBe(true);
            expect(
              yield* failureOf(attachNativeProcessHost({ nonce, token })),
            ).toBe("transport_failed");
            /** A Node that starts after the lease ran out finds no helper to adopt, and registers nothing. */
            const late = yield* adoptionOf(launched, nonce);
            expect(yield* failureOf(adapter.adopt(late.adoption))).toBe(
              "transport_failed",
            );
            expect(yield* Ref.get(late.registrations)).toBe(0);
          }),
        ),
      TIMEOUT_MILLISECONDS,
    );

    it.live(
      "adopts the Terminal of a Node that went away: the same shell goes on and answers control",
      () =>
        Effect.scoped(
          Effect.gen(function* () {
            const launched = yield* hostWithLease(60_000);
            const { adapter, cut, prepared, process_, request } = launched;
            const before = yield* Ref.make("");
            yield* readUntil(process_.standardOutput, before, (text) =>
              ticks(text).includes(2),
            );
            const { closeInput, nonce } = yield* keptCut(cut);
            yield* closeInput;

            /** A wrong token, a wrong nonce and a prepared answer of another tier adopt nothing and register nothing. */
            const wrongToken = yield* adoptionOf(
              { ...launched, token: randomBytes(32) },
              nonce,
            );
            const wrongNonce = yield* adoptionOf(launched, randomBytes(32));
            const wrongTier = yield* adoptionOf(
              {
                ...launched,
                prepared: { ...prepared, selectedTier: "vouched_runtime" },
              },
              nonce,
            );
            const refusals = yield* Effect.all(
              [wrongToken, wrongNonce, wrongTier].map(({ adoption }) =>
                failureOf(adapter.adopt(adoption)),
              ),
            );
            expect(refusals).toEqual([
              "transport_failed",
              "transport_failed",
              "transport_failed",
            ]);
            const registeredByRefused = yield* Effect.all(
              [wrongToken, wrongNonce, wrongTier].map(({ registrations }) =>
                Ref.get(registrations),
              ),
            );
            expect(registeredByRefused).toEqual([0, 0, 0]);

            /** The right record adopts the same Terminal once, after the refusals. */
            const { adoption, registrations } = yield* adoptionOf(
              launched,
              nonce,
            );
            const adopted = yield* adapter.adopt(adoption);
            expect(adopted.treeId).toBe("process_adopted");
            expect(yield* Ref.get(registrations)).toBe(1);

            const after = yield* Ref.make("");
            yield* readUntil(
              adopted.standardOutput,
              after,
              (text) => ticks(text).length >= 2,
            );
            const shells = pids(
              `${yield* Ref.get(before)}${yield* Ref.get(after)}`,
            );

            /** The next Terminal operation follows the last one the first Node made, and close ends the tree with proof. */
            const control = adopted.terminalControl;
            if (control === undefined) {
              return yield* Effect.die("The adopted Terminal has no control.");
            }
            const terminal = {
              generation: 1,
              terminalId: request.interactiveTerminal?.terminalId ?? "",
            };
            const resized = yield* control.resize({
              ...terminal,
              columns: 100,
              nativeOperationSequence: 2,
              rows: 30,
            });
            const closed = yield* control.close({
              ...terminal,
              nativeOperationSequence: 3,
            });
            const exited = yield* adopted.exit.pipe(Effect.timeout(WAIT));
            expect({
              closeProof: closed.cleanup.state,
              exit: exited.state,
              firstFrameIndex: adopted.firstFrameIndex,
              replaysFromTheFirstFrame: countsFromOne(yield* Ref.get(after)),
              resized: resized.operation,
              sameShell: shells.size,
            }).toEqual({
              closeProof: "clean",
              exit: "exited",
              firstFrameIndex: 0n,
              replaysFromTheFirstFrame: true,
              resized: "resize",
              sameShell: 1,
            });
          }),
        ),
      TIMEOUT_MILLISECONDS,
    );
  },
);
