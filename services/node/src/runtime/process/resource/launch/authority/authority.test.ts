import { lstat, mkdir, mkdtemp, realpath, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Effect } from "effect";
import { afterEach, expect, it } from "vitest";

import type { RegisteredProcessResourceLaunchRequest } from "../../contract/index.js";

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

const requireAuthority = (request: RegisteredProcessResourceLaunchRequest) => {
  const authority = request.repositoryAuthority;
  if (authority === undefined) throw new Error("Repository authority missing.");
  return authority;
};

it("refuses a launch whose Git common folder identity changed", async () => {
  const request = await executionRequest();
  const authority = requireAuthority(request);
  await expect(
    Effect.runPromise(
      verifyProcessLaunchAuthority({
        ...request,
        repositoryAuthority: {
          ...authority,
          gitCommonInode: (BigInt(authority.gitCommonInode) + 1n).toString(),
        },
      }),
    ),
  ).rejects.toMatchObject({ code: "repository_invalid" });
});

it("refuses a launch whose working folder is a subfolder of the root", async () => {
  const request = await executionRequest();
  const authority = requireAuthority(request);
  const subfolder = join(authority.rootPath, "nested");
  await mkdir(subfolder);
  await expect(
    Effect.runPromise(
      verifyProcessLaunchAuthority({ ...request, workingDirectory: subfolder }),
    ),
  ).rejects.toMatchObject({ code: "repository_invalid" });
});

it("refuses a root reached through a symlink even when its identity matches", async () => {
  const request = await executionRequest();
  const authority = requireAuthority(request);
  const repository = join(authority.rootPath, "repository");
  await mkdir(repository);
  const linked = join(authority.rootPath, "linked");
  await symlink(authority.rootPath, linked, "dir");
  const linkedRoot = join(linked, "repository");
  const metadata = await lstat(linkedRoot, { bigint: true });
  const linkedAuthority = {
    ...authority,
    rootDevice: metadata.dev.toString(),
    rootInode: metadata.ino.toString(),
    rootPath: linkedRoot,
  };
  await expect(
    Effect.runPromise(
      verifyProcessLaunchAuthority({
        ...request,
        repositoryAuthority: { ...linkedAuthority, rootPath: repository },
        workingDirectory: repository,
      }),
    ),
  ).resolves.toBeUndefined();
  await expect(
    Effect.runPromise(
      verifyProcessLaunchAuthority({
        ...request,
        repositoryAuthority: linkedAuthority,
        workingDirectory: linkedRoot,
      }),
    ),
  ).rejects.toMatchObject({ code: "repository_invalid" });
});

it("refuses an interactive Terminal launch with no repository authority", async () => {
  const request = await executionRequest();
  await expect(
    Effect.runPromise(
      verifyProcessLaunchAuthority({
        ...request,
        owner: {
          commandId: "command_terminal",
          kind: "interactive-terminal",
          terminalId: "terminal_launch",
          workspaceId: "workspace_execution",
        },
        repositoryAuthority: undefined,
      }),
    ),
  ).rejects.toMatchObject({ code: "repository_invalid" });
});
