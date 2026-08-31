import { mkdtemp, realpath, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { Effect, Layer } from "effect";
import { describe, expect, it } from "vitest";

import { RepositoryInspector } from "../../../project-workspace/repository/inspector.js";
import { makeNodeRuntimeError } from "../../errors.js";

import {
  execFilePromise,
  fixture,
  supportsDarwinHost,
} from "./darwin-native-host.integration-support.js";
import { makeDarwinCompatibilitySourceCandidateLayer } from "./darwin-source-candidate-layer.js";
import { ProcessResourceManager } from "./service.js";

const describeDarwin = supportsDarwinHost ? describe : describe.skip;

describeDarwin("Git ProcessResourceManager migration", () => {
  it("runs RepositoryInspector through the E2 system-Git source composition and rejects hostile roots", async () => {
    const root = await realpath(
      await mkdtemp(join(fixture.root, "e2-system-git-repository-")),
    );
    const link = join(fixture.root, "e2-system-git-link");
    await execFilePromise("/usr/bin/git", ["-C", root, "init", "--quiet"]);
    await execFilePromise("/usr/bin/git", [
      "-C",
      root,
      "config",
      "user.email",
      "maia@example.invalid",
    ]);
    await execFilePromise("/usr/bin/git", [
      "-C",
      root,
      "config",
      "user.name",
      "Maia Test",
    ]);
    await writeFile(join(root, "README.md"), "# E2 system Git proof\n", "utf8");
    await execFilePromise("/usr/bin/git", ["-C", root, "add", "README.md"]);
    await execFilePromise("/usr/bin/git", [
      "-C",
      root,
      "commit",
      "--quiet",
      "--message",
      "E2 system Git proof",
    ]);
    const nested = await realpath(await mkdtemp(join(root, "nested-")));
    await symlink(root, link);

    const sourceLayer = makeDarwinCompatibilitySourceCandidateLayer({
      identity: {
        basename: fixture.artifact.basename,
        protocolVersion: fixture.artifact.protocolVersion,
        sha256: fixture.artifact.sha256,
        targetTriple: fixture.artifact.targetTriple,
      },
      nodeExecutablePath: fixture.artifact.nodeExecutablePath,
    });
    const repositoryLayer = RepositoryInspector.layer.pipe(
      Layer.provideMerge(sourceLayer),
    );
    const observed = await Effect.runPromise(
      Effect.gen(function* () {
        const inspector = yield* RepositoryInspector;
        const manager = yield* ProcessResourceManager;
        const inspected = yield* inspector.inspect({
          owner: {
            commandId: "command_e2_system_git",
            kind: "git-inspection",
          },
          rootPath: root,
        });
        const nestedResult = yield* Effect.result(
          inspector.inspect({
            owner: {
              commandId: "command_e2_nested_root",
              kind: "git-inspection",
            },
            rootPath: nested,
          }),
        );
        const linkResult = yield* Effect.result(
          inspector.inspect({
            owner: {
              commandId: "command_e2_symbolic_root",
              kind: "git-inspection",
            },
            rootPath: link,
          }),
        );
        return {
          activeCount: yield* manager.activeCount,
          health: yield* manager.health,
          inspected,
          linkResult,
          nestedResult,
        };
      }).pipe(
        Effect.timeoutOrElse({
          duration: "15 seconds",
          orElse: () =>
            Effect.fail(
              makeNodeRuntimeError(
                "deadline_exceeded",
                "The E2 system-Git consumer lifecycle missed its deadline.",
              ),
            ),
        }),
        Effect.provide(repositoryLayer),
      ),
    );

    expect(observed.inspected).toMatchObject({ dirty: false, rootPath: root });
    expect(observed.nestedResult).toMatchObject({
      _tag: "Failure",
      failure: { code: "repository_invalid" },
    });
    expect(observed.linkResult).toMatchObject({
      _tag: "Failure",
      failure: { code: "repository_invalid" },
    });
    expect(observed.activeCount).toBe(0);
    expect(observed.health.capability).toMatchObject({
      mode: "macos_cooperative",
      releaseQualified: false,
      sourceCandidate: true,
    });
  });
});
