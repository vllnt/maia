import { it } from "@effect/vitest";
import { Effect, FileSystem, Ref } from "effect";
import { describe, expect } from "vitest";

import { makeNodeRuntimeError } from "../../runtime/errors/index.js";
import type { ProcessResourceManagerService } from "../../runtime/process/resource/contract/index.js";
import { forkHandoff } from "../../session/handoff/index.js";
import type { ExecutorSessionActivationInput } from "../conversation/index.js";

import {
  openPiExecutorConversation,
  type PiExecutorDependencies,
  writePiRecord,
} from "./conversation.js";
import { PI_EXECUTOR_CHUNK_BYTES, type PiExecutorId } from "./launch.js";

const activation = (kind: PiExecutorId): ExecutorSessionActivationInput => ({
  access: "read",
  activationAttemptId: "launching:attempt",
  commandId: "command_pi_open",
  executor: { connectionId: "connection_gateway", kind },
  nodePrivateRoot: "/state/private",
  onFailed: () => Effect.void,
  onStarted: () => Effect.void,
  request: { kind: "start" },
  runtimeDirectory: "/state/run/0",
  sessionId: "session_pi",
  turns: {
    beforeDispatch: () => Effect.void,
    claimNext: () => Effect.undefined,
    onCompleted: () => Effect.void,
    onFailed: () => Effect.void,
    onInterrupted: () => Effect.void,
    onStarted: () => Effect.void,
  },
  workingDirectory: "/work/tree",
  workspaceId: "workspace_pi",
});

const reachedManager = () =>
  Effect.die(new Error("The launch reached the manager."));

/** A manager no test here reaches: a launch fails before it spawns anything. */
const unreachedManager = new Proxy(
  {},
  { get: () => reachedManager },
) as ProcessResourceManagerService;

const NOT_APPROVED = "The executable was read after the extension check.";

/** Dependencies with no Pi extension; the executable read counts and refuses. */
const withoutExtension = (reads: Ref.Ref<number>): PiExecutorDependencies => ({
  environment: {},
  fileSystem: FileSystem.makeNoop({}),
  manager: unreachedManager,
  readConnection: () => Effect.die(new Error("No Connection is read.")),
  resolveExecutable: () =>
    Ref.update(reads, (count) => count + 1).pipe(
      Effect.andThen(
        Effect.fail(
          makeNodeRuntimeError("command_not_implemented", NOT_APPROVED),
        ),
      ),
    ),
});

const open = (executorId: PiExecutorId, reads: Ref.Ref<number>) =>
  openPiExecutorConversation({
    activation: activation(executorId),
    dependencies: withoutExtension(reads),
    executorId,
  }).pipe(Effect.scoped, Effect.flip);

describe("a launch without Maia's Pi extension", () => {
  it.effect("fails closed for pi before it reads the approved executable", () =>
    Effect.gen(function* () {
      const reads = yield* Ref.make(0);
      const failure = yield* open("pi", reads);
      expect(failure).toMatchObject({
        code: "transport_failed",
        message: "The pi executor has no Maia extension to load.",
      });
      expect(yield* Ref.get(reads)).toBe(0);
    }),
  );

  it.effect("goes on for maia-agent, which loads no extension", () =>
    Effect.gen(function* () {
      const reads = yield* Ref.make(0);
      const failure = yield* open("maia-agent", reads);
      expect(failure.message).toBe(NOT_APPROVED);
      expect(yield* Ref.get(reads)).toBe(1);
    }),
  );
});

describe("a prompt record larger than one process-host chunk", () => {
  it.effect(
    "reaches the process in chunks the host takes, as one whole record: a fork's first prompt with its handoff",
    () =>
      Effect.gen(function* () {
        const written: Uint8Array[] = [];
        // The native process host refuses a chunk past its limit (AGENT-FORK-FRAME).
        const input = {
          write: (chunk: Uint8Array) =>
            chunk.byteLength > PI_EXECUTOR_CHUNK_BYTES
              ? Effect.fail(
                  makeNodeRuntimeError(
                    "frame_invalid",
                    "The Maia native process-host protocol failed closed.",
                  ),
                )
              : Effect.sync(() => {
                  written.push(chunk);
                }),
        };
        const message = forkHandoff(
          "session_source",
          [{ inputText: "Read the notes.", responseText: "é".repeat(9000) }],
          "Now list the risks.",
        );
        const record = { id: "maia-2", message, type: "prompt" };
        yield* writePiRecord(input, record);
        const sent = Buffer.concat(written).toString("utf8");
        expect(written.length).toBeGreaterThan(1);
        expect(sent).toBe(`${JSON.stringify(record)}\n`);
        yield* writePiRecord(input, { id: "maia-3", type: "get_state" });
        expect(written.at(-1)?.byteLength).toBeLessThan(64);
      }),
  );
});
