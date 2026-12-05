import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { it } from "@effect/vitest";
import { EXECUTOR_HOST_ERROR_CODES } from "@maiaos/protocol";
import { Effect, FileSystem } from "effect";
import { describe, expect } from "vitest";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";
import type { ManagedProcessExit } from "../../runtime/process/resource/index.js";
import type {
  ContainedScriptRunner,
  SetupWorktree,
} from "../../session/index.js";

import { makeRoutinePrecheck, type PrecheckedFire } from "./index.js";

type RunInput = Parameters<ContainedScriptRunner>[0];

const command = ["/bin/sh", "precheck.sh"] as const;

/** A Workspace folder holding `precheck.sh`, and the precheck over it with a runner that answers `outcome`. */
const precheckOver = (
  outcome: Effect.Effect<ManagedProcessExit, NodeRuntimeError>,
) =>
  Effect.gen(function* () {
    const root = yield* Effect.acquireRelease(
      Effect.promise(async () =>
        realpath(await mkdtemp(join(tmpdir(), "maia-precheck-unit-"))),
      ),
      (folder) =>
        Effect.promise(() => rm(folder, { force: true, recursive: true })),
    );
    yield* Effect.promise(() =>
      writeFile(join(root, "precheck.sh"), "exit 0\n"),
    );
    const worktree: SetupWorktree = {
      gitCommonDevice: 1n,
      gitCommonDirectory: join(root, ".git"),
      gitCommonInode: 1n,
      rootDevice: 1n,
      rootInode: 1n,
      rootPath: root,
      workspaceId: "workspace_01",
    };
    const runs: RunInput[] = [];
    const workspace = { ready: true };
    const host = { sandbox: true };
    const precheck = makeRoutinePrecheck({
      fileSystem: yield* FileSystem.FileSystem.pipe(
        Effect.provide(NodeFileSystem.layer),
      ),
      ready: Effect.suspend(() =>
        host.sandbox
          ? Effect.void
          : Effect.fail(
              makeNodeRuntimeError(
                EXECUTOR_HOST_ERROR_CODES.bubblewrap,
                "No bubblewrap here.",
              ),
            ),
      ),
      run: (input) =>
        Effect.sync(() => runs.push(input)).pipe(Effect.andThen(outcome)),
      scratchRoot: root,
      workspace: () =>
        workspace.ready
          ? Effect.succeed(worktree)
          : Effect.fail(makeNodeRuntimeError("resource_not_found", "Gone.")),
    });
    const digest = yield* precheck.digest({
      command,
      projectId: "project_1",
    });
    const fire = (confirmed = digest): PrecheckedFire => ({
      fireId: `fire_${"a".repeat(32)}`,
      precheck: { command, digest: confirmed, timeoutSeconds: 7 },
      template: { projectId: "project_1" },
    });
    return { fire, host, precheck, runs, workspace };
  });

/** The managed process contract reports a missing exit code or signal as null. */
const none = JSON.parse("null") as null;

const exitedBy = (
  code: number | undefined,
  signal?: string,
): ManagedProcessExit => ({
  code: code ?? none,
  signal: signal ?? none,
  state: "exited",
});
const exited = (code: number) => exitedBy(code);

describe("a create on a host that cannot run the contained script runner", () => {
  it.effect(
    "refuses the precheck's digest, so the preview and the confirmation refuse the create and nothing waits to fail at a fire",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const node = yield* precheckOver(Effect.succeed(exited(0)));
          node.host.sandbox = false;

          const refused = yield* Effect.flip(
            node.precheck.digest({ command, projectId: "project_1" }),
          );

          expect(refused.code).toBe(EXECUTOR_HOST_ERROR_CODES.bubblewrap);
          expect(node.runs).toHaveLength(0);
        }),
      ),
  );
});

describe("routine precheck verdicts", () => {
  it.effect(
    "runs the fire on exit 0, read-only, without the Git directory and bounded by its timeout",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const node = yield* precheckOver(Effect.succeed(exited(0)));
          expect(yield* node.precheck.run(node.fire())).toBe("run");
          expect(node.runs).toHaveLength(1);
          expect(node.runs[0]).toMatchObject({
            command,
            gitCommonReadable: false,
            readOnlyWorktree: true,
            wallTimeMilliseconds: 7000,
          });
        }),
      ),
  );

  it.effect("skips the fire on another exit code", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const node = yield* precheckOver(Effect.succeed(exited(3)));
        expect(yield* node.precheck.run(node.fire())).toEqual({
          outcome: "skipped",
          reason: "precheck_skipped",
        });
      }),
    ),
  );

  it.effect(
    "fails the fire when the script dies by a signal, runs past its timeout, or cannot start",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const signalled = yield* precheckOver(
            Effect.succeed(exitedBy(undefined, "SIGKILL")),
          );
          expect(yield* signalled.precheck.run(signalled.fire())).toEqual({
            outcome: "failed",
            reason: "precheck_failed",
          });
          const late = yield* precheckOver(
            Effect.fail(makeNodeRuntimeError("deadline_exceeded", "Late.")),
          );
          expect(yield* late.precheck.run(late.fire())).toEqual({
            outcome: "failed",
            reason: "precheck_timeout",
          });
          const broken = yield* precheckOver(
            Effect.fail(makeNodeRuntimeError("path_invalid", "Broken.")),
          );
          expect(yield* broken.precheck.run(broken.fire())).toEqual({
            outcome: "failed",
            reason: "precheck_failed",
          });
        }),
      ),
  );

  it.effect(
    "never runs a script whose digest differs from the confirmed one",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const node = yield* precheckOver(Effect.succeed(exited(0)));
          expect(
            yield* node.precheck.run(node.fire(`sha256:${"0".repeat(64)}`)),
          ).toEqual({ outcome: "failed", reason: "precheck_unconfirmed" });
          expect(node.runs).toHaveLength(0);
        }),
      ),
  );

  it.effect("fails the fire when the Project has no ready Workspace", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const node = yield* precheckOver(Effect.succeed(exited(0)));
        node.workspace.ready = false;
        expect(yield* node.precheck.run(node.fire())).toEqual({
          outcome: "failed",
          reason: "workspace_unavailable",
        });
        expect(node.runs).toHaveLength(0);
      }),
    ),
  );
});
