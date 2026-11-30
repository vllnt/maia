import { it } from "@effect/vitest";
import { Effect, FileSystem, Ref } from "effect";
import { describe, expect } from "vitest";

import { makeNodeRuntimeError } from "../../runtime/errors/index.js";
import type { ProcessResourceManagerService } from "../../runtime/process/resource/contract/index.js";
import type { ExecutorSessionActivationInput } from "../conversation/index.js";

import {
  openPiExecutorConversation,
  type PiExecutorDependencies,
} from "./conversation.js";
import type { PiExecutorId } from "./launch.js";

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
