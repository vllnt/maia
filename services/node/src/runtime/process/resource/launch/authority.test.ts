import { lstat, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Effect } from "effect";
import { afterEach, expect, it } from "vitest";

import type { RegisteredProcessResourceLaunchRequest } from "../contract/index.js";

import { verifyProcessLaunchAuthority } from "./authority.js";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { force: true, recursive: true })),
  );
});

const executionRequest =
  async (): Promise<RegisteredProcessResourceLaunchRequest> => {
    const created = await mkdtemp(join(tmpdir(), "maia-launch-authority-"));
    roots.push(created);
    const root = await realpath(created);
    const metadata = await lstat(root, { bigint: true });
    return {
      arguments_: [],
      environment: {},
      executable: "/usr/bin/true",
      limits: {
        maximumCpuTimeMilliseconds: 1000,
        maximumMemoryBytes: 1024 * 1024,
        maximumProcessCount: 1,
        maximumWallTimeMilliseconds: 1000,
      },
      owner: {
        commandId: "command_execution",
        kind: "execution-command",
        workspaceId: "workspace_execution",
      },
      repositoryAuthority: {
        gitCommonDevice: metadata.dev.toString(),
        gitCommonDirectory: root,
        gitCommonInode: metadata.ino.toString(),
        rootDevice: metadata.dev.toString(),
        rootInode: metadata.ino.toString(),
        rootPath: root,
      },
      selectedTier: "vouched_runtime",
      standardInput: "ignore",
      streamLimits: {
        maximumDataChunkBytes: 1024,
        maximumPendingInputBytes: 1024,
        maximumPendingOutputBytes: 1024,
      },
      workingDirectory: root,
    };
  };

it("revalidates execution command repository identity at launch", async () => {
  const request = await executionRequest();
  await expect(
    Effect.runPromise(verifyProcessLaunchAuthority(request)),
  ).resolves.toBeUndefined();
  const authority = request.repositoryAuthority;
  if (authority === undefined) throw new Error("Repository authority missing.");
  await expect(
    Effect.runPromise(
      verifyProcessLaunchAuthority({
        ...request,
        repositoryAuthority: {
          ...authority,
          rootInode: (BigInt(authority.rootInode) + 1n).toString(),
        },
      }),
    ),
  ).rejects.toMatchObject({ code: "repository_invalid" });
});
