import { Cause, Effect, Exit, Option } from "effect";
import { describe, expect, it } from "vitest";

import {
  runSupervisedCli,
  SupervisedCliFailure,
  type SupervisedCliRequest,
} from "./built-session-cli-supervisor.js";
import { inspectBuiltSessionStrongProvider } from "./built-session-execution-policy.js";

const requestFor = (
  extra: Partial<SupervisedCliRequest> = {},
): SupervisedCliRequest => ({
  cliArguments: extra.cliArguments ?? ["-e", "process.exit(0)"],
  deadlineMilliseconds: extra.deadlineMilliseconds ?? 50,
  environment: extra.environment ?? {},
  forceKillAfterMilliseconds: extra.forceKillAfterMilliseconds ?? 10,
  maxOutputBytes: extra.maxOutputBytes ?? 1024,
  postKillWaitMilliseconds: extra.postKillWaitMilliseconds ?? 10,
  program: extra.program ?? process.execPath,
  stdin: extra.stdin,
  streamSettleMilliseconds: extra.streamSettleMilliseconds ?? 10,
});

describe("built-session CLI supervisor", () => {
  it("fails platform_unsupported before creating a helper or CLI target", async () => {
    const status = inspectBuiltSessionStrongProvider();
    expect(status.available).toBe(false);
    const failed = await Effect.runPromise(
      runSupervisedCli(requestFor()).pipe(Effect.flip),
    );
    expect(failed).toBeInstanceOf(SupervisedCliFailure);
    expect(failed.reason).toBe("platform_unsupported");
    expect(failed.helpersCreated).toBe(0);
    expect(failed.targetsCreated).toBe(0);
  });

  it("does not spawn when the public deadline is already one millisecond", async () => {
    const failed = await Effect.runPromise(
      runSupervisedCli(
        requestFor({
          deadlineMilliseconds: 1,
          forceKillAfterMilliseconds: 1,
          postKillWaitMilliseconds: 1,
          streamSettleMilliseconds: 1,
        }),
      ).pipe(Effect.flip),
    );
    expect(failed.reason).toBe("platform_unsupported");
    expect(failed.targetsCreated).toBe(0);
  });

  it("does not spawn when zero extra process budget remains after the reserve", async () => {
    const exit = await Effect.runPromise(
      runSupervisedCli(
        requestFor({
          deadlineMilliseconds: 0,
          forceKillAfterMilliseconds: 1,
          postKillWaitMilliseconds: 1,
          streamSettleMilliseconds: 1,
        }),
      ).pipe(Effect.exit),
    );
    expect(Exit.isFailure(exit)).toBe(true);
    if (!Exit.isFailure(exit)) {
      throw new Error("Expected a zero extra-budget supervisor call to fail.");
    }
    expect(
      Option.getOrUndefined(Cause.findErrorOption(exit.cause))?.reason,
    ).toBe("spawn");
  });

  it("maps a second public call idempotently to the same unsupported rejection", async () => {
    const first = await Effect.runPromise(
      runSupervisedCli(requestFor()).pipe(Effect.flip),
    );
    const second = await Effect.runPromise(
      runSupervisedCli(requestFor()).pipe(Effect.flip),
    );
    expect(first.reason).toBe("platform_unsupported");
    expect(second.reason).toBe("platform_unsupported");
    expect(first.targetsCreated + second.targetsCreated).toBe(0);
  });
});
