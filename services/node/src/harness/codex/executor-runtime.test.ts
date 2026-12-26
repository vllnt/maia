import { Effect } from "effect";
import { describe, expect, it } from "vitest";

import { steerUnsupported } from "../../testing/fake-runtimes/index.js";
import type { ExecutorRuntimeService } from "../conversation/index.js";

import {
  authorizedCodexExecutable,
  codexCliRegistration,
} from "./executor-runtime.js";

const runtime: ExecutorRuntimeService = {
  activateSession: () => Effect.void,
  interruptRunningTurn: () =>
    Effect.die("A registration test never interrupts."),
  observeSessions: Effect.succeed([]),
  steerRunningTurn: steerUnsupported,
  stopSession: () => Effect.succeed(true),
  wakeSession: () => Effect.void,
};

describe("Codex executor registration", () => {
  it("declares native steer next to the interrupt and turn start it builds on", () => {
    expect(codexCliRegistration(runtime).capabilities).toMatchObject({
      interrupt: true,
      steer: true,
      turnStart: true,
    });
  });
});

describe("Codex executor authorization gate", () => {
  it("launches only the actively authorized executable", async () => {
    const resolve = authorizedCodexExecutable(() =>
      Effect.succeed({
        authorization: {
          executablePath: "/opt/codex/bin/codex",
          state: "active",
        },
      }),
    );
    expect(await Effect.runPromise(resolve())).toEqual({
      executable: "/opt/codex/bin/codex",
      prefixArguments: [],
    });
  });

  it("fails closed without active authorization", async () => {
    const states = [
      undefined,
      { authorization: { executablePath: "/x", state: "revoked" } },
    ];
    const outcomes = await Promise.all(
      states.map((shown) =>
        Effect.runPromise(
          Effect.flip(authorizedCodexExecutable(() => Effect.succeed(shown))()),
        ),
      ),
    );
    expect(outcomes.map((error) => error.code)).toEqual([
      "command_not_implemented",
      "command_not_implemented",
    ]);
  });

  it("leads a fenced refusal with the step that approves Codex again, then the restart", async () => {
    const fenced = await Effect.runPromise(
      Effect.flip(
        authorizedCodexExecutable(() =>
          Effect.succeed({
            authorization: { executablePath: "/x", state: "cleanup_unknown" },
          }),
        )(),
      ),
    );
    expect(fenced.message).toContain(
      "run 'maia integration remove codex', then 'maia integration plan codex' and 'apply'. If remove settles cleanup_unknown again, end any leftover Codex or maia-process-host process, restart the Node and run remove once more.",
    );
  });
});
