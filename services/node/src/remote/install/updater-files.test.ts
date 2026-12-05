import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { ConfigProvider, Effect, Exit, type FileSystem } from "effect";
import { describe, expect, it } from "vitest";

import {
  assertNotPaused,
  defaultPauseFile,
  pauseUpdates,
  resumeUpdates,
} from "./pause.js";

const run = <TValue, TError>(
  effect: Effect.Effect<TValue, TError, FileSystem.FileSystem>,
) => Effect.runPromiseExit(Effect.provide(effect, NodeFileSystem.layer));

const flagFile = async (): Promise<string> =>
  join(await mkdtemp(join(tmpdir(), "maia-pause-")), "state", "update-paused");

describe("the update kill switch", () => {
  it("lets an update run until someone pauses", async () => {
    expect(Exit.isSuccess(await run(assertNotPaused(await flagFile())))).toBe(
      true,
    );
  });

  it("stops every stage while paused and names the reason and the way out", async () => {
    const file = await flagFile();
    await run(pauseUpdates(file, "bad canary"));
    expect(await readFile(file, "utf8")).toBe("bad canary");
    const error = await Effect.runPromise(
      Effect.provide(Effect.flip(assertNotPaused(file)), NodeFileSystem.layer),
    );
    expect(error.code).toBe("paused");
    expect(error.detail).toBe("bad canary");
    expect(error.remedy).toContain("remote resume");
  });

  it("lets updates run again after a resume, and resuming twice is fine", async () => {
    const file = await flagFile();
    await run(pauseUpdates(file, ""));
    await run(resumeUpdates(file));
    await run(resumeUpdates(file));
    expect(Exit.isSuccess(await run(assertNotPaused(file)))).toBe(true);
  });

  it("pauses an install job in a Node that points XDG_STATE_HOME at its profile", async () => {
    const home = await mkdtemp(join(tmpdir(), "maia-pause-home-"));
    const inEnvironment = <TValue, TError>(
      environment: Record<string, string>,
      effect: Effect.Effect<TValue, TError, FileSystem.FileSystem>,
    ) =>
      Effect.runPromiseExit(
        effect.pipe(
          Effect.provide(NodeFileSystem.layer),
          Effect.provide(
            ConfigProvider.layer(ConfigProvider.fromEnv({ env: environment })),
          ),
        ),
      );
    const shell = { ["HOME"]: home, ["XDG_STATE_HOME"]: join(home, "ambient") };
    const job = { ["HOME"]: home, ["XDG_STATE_HOME"]: join(home, "profile") };
    const pause = Effect.flatMap(defaultPauseFile, (file) =>
      pauseUpdates(file, "bad canary"),
    );
    const check = Effect.flatMap(defaultPauseFile, assertNotPaused);
    expect(Exit.isSuccess(await inEnvironment(job, check))).toBe(true);
    await inEnvironment(shell, pause);
    expect(Exit.isFailure(await inEnvironment(job, check))).toBe(true);
    expect(
      await readFile(join(home, ".local/state/maia/update-paused"), "utf8"),
    ).toBe("bad canary");
  });
});
