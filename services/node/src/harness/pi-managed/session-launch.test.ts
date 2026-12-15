import { execFileSync } from "node:child_process";
import {
  chmod,
  cp,
  mkdir,
  mkdtemp,
  realpath,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { Effect } from "effect";
import { afterEach, describe, expect, it, vi } from "vitest";

import { PROVIDER_CREDENTIAL_LEASE_TTL_MS } from "../../provider/index.js";
import {
  hasAuthorizedSpawn,
  type ProcessResourceManagerAuthorizedSpawn,
  processResourceManagerAuthorizedSpawn,
  type ProcessResourceManagerService,
  validateProcessLaunch,
} from "../../runtime/process/resource/contract/index.js";
import {
  inspectManagedPiWorkerArtifact,
  inspectSkillsFiles,
  releaseIdentityOf,
} from "../../runtime/process/resource/launch/index.js";

import {
  acquireManagedPiWorkerSession,
  managedPiLaunchRequest,
  managedPiRuntimeIdentity,
  prepareManagedPiAgentDirectory,
  resolveManagedPiWorkerArtifact,
} from "./session-launch.js";

const roots = new Set<string>();

afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(
    [...roots].map(async (root) => rm(root, { force: true, recursive: true })),
  );
  roots.clear();
});

const workspaceEntry = (): string =>
  fileURLToPath(import.meta.resolve("@maiaos/agent/managed-worker"));

const agentPackage = (): string => dirname(dirname(dirname(workspaceEntry())));

/** The quoted folders of the refusal's `chmod -R go-w` command. */
const commandFolders = (error: unknown): readonly string[] => {
  const message = error instanceof Error ? error.message : String(error);
  const command = /chmod -R go-w ((?:'[^']+' ?)+)/u.exec(message)?.[1] ?? "";
  return [...command.matchAll(/'([^']+)'/gu)].map((match) => match[1] ?? "");
};

/** The folders of `folders` that group or others can still write. */
const groupWritable = async (
  folders: readonly string[],
): Promise<readonly string[]> => {
  const modes = await Promise.all(
    folders.map(async (folder) => {
      const { mode } = await stat(folder);
      return { folder, mode };
    }),
  );
  return modes
    .filter(({ mode }) => (mode & 0o022) !== 0)
    .map(({ folder }) => folder);
};

const writePackage = async (
  folder: string,
  manifest: object,
): Promise<void> => {
  await mkdir(folder, { recursive: true });
  await writeFile(join(folder, "package.json"), JSON.stringify(manifest));
  await writeFile(join(folder, "index.js"), "module.exports = {};\n");
};

const SKILLS_MANIFEST = {
  bin: { skills: "index.js" },
  dependencies: { tar: "^7", yaml: "^2" },
  name: "skills",
  version: "1.7.0",
};

type Layout = {
  readonly agent: string;
  /** The Node's own package, whose manifest the Skills check reads. */
  readonly node: string;
  /** A package of another tool, which the command must leave alone. */
  readonly other: string;
  /** The Skills package and its dependencies, by real path. */
  readonly skills: readonly string[];
  /** Whether the Skills check accepts this layout once its folders are safe. */
  readonly skillsChecked: boolean;
};

/** Where pnpm puts one package: its own folder, dependencies as sibling links. */
type PackageFolder = (name: string, version: string) => string;

/** A pnpm layout: every package in its own folder, joined by symlinks. */
const pnpmLayout = async (
  folderOf: PackageFolder,
  skillsChecked: boolean,
): Promise<Layout> => {
  const node = folderOf("@maiaos/node", "1.0.0");
  const agent = folderOf("@maiaos/agent", "1.0.0");
  const skills = folderOf("skills", "1.7.0");
  const tar = folderOf("tar", "7.0.0");
  const yaml = folderOf("yaml", "2.0.0");
  const other = folderOf("other-tool", "1.0.0");
  await writePackage(node, { name: "@maiaos/node", version: "1.0.0" });
  await cp(agentPackage(), agent, { recursive: true });
  await writePackage(skills, SKILLS_MANIFEST);
  await writePackage(tar, { name: "tar", version: "7.0.0" });
  await writePackage(yaml, { name: "yaml", version: "2.0.0" });
  await writePackage(other, { name: "other-tool", version: "1.0.0" });
  await symlink(skills, join(dirname(dirname(node)), "skills"));
  await symlink(tar, join(dirname(skills), "tar"));
  await symlink(yaml, join(dirname(skills), "yaml"));
  return { agent, node, other, skills: [skills, tar, yaml], skillsChecked };
};

/** pnpm `add -g`: a global store whose packages sit in hashed folders. */
const pnpmGlobalStore = async (base: string): Promise<Layout> =>
  pnpmLayout(
    (name, version) =>
      join(
        base,
        "store/v11/links",
        name.includes("/") ? name : `@/${name}`,
        version,
        "h",
        "node_modules",
        name,
      ),
    false,
  );

/** pnpm in a project: the virtual store under the project's `node_modules`. */
const pnpmProject = async (base: string): Promise<Layout> =>
  pnpmLayout(
    (name, version) =>
      join(
        base,
        "project/node_modules/.pnpm",
        `${name.replace("/", "+")}@${version}`,
        "node_modules",
        name,
      ),
    true,
  );

/** Dependencies nested under the Node's own package, beside another tool's package. */
const nestedInstall = async (base: string): Promise<Layout> => {
  const modules = join(base, "prefix/lib/node_modules");
  const node = join(modules, "@maiaos/node");
  const nested = join(node, "node_modules");
  const agent = join(nested, "@maiaos/agent");
  const skills = join(nested, "skills");
  const tar = join(nested, "tar");
  const yaml = join(skills, "node_modules/yaml");
  const other = join(modules, "other-tool");
  await writePackage(node, { name: "@maiaos/node", version: "1.0.0" });
  await cp(agentPackage(), agent, { recursive: true });
  await writePackage(skills, SKILLS_MANIFEST);
  await writePackage(tar, { name: "tar", version: "7.0.0" });
  await writePackage(yaml, { name: "yaml", version: "2.0.0" });
  await writePackage(other, { name: "other-tool", version: "1.0.0" });
  return {
    agent,
    node,
    other,
    skills: [skills, tar, yaml],
    skillsChecked: true,
  };
};

/** The Skills check's refusal for the Node module, or an empty string when it passes. */
const skillsRefusal = (nodeModule: string) =>
  Effect.runPromise(
    inspectSkillsFiles({ fromUrl: pathToFileURL(nodeModule).href }).pipe(
      Effect.provide(NodeFileSystem.layer),
      Effect.as(""),
      Effect.catch((error) => Effect.succeed(String(error))),
    ),
  );

const refusal = async (
  ...input: Parameters<typeof resolveManagedPiWorkerArtifact>
) => Effect.runPromise(Effect.flip(resolveManagedPiWorkerArtifact(...input)));

const otherRelease = () => ({
  ...releaseIdentityOf(
    inspectManagedPiWorkerArtifact({ entryPath: workspaceEntry() }),
  ),
  entrySha256: "0".repeat(64),
});

/** A copy of the agent package, under `node_modules` when `installed`. */
const copiedAgent = async (installed: boolean): Promise<string> => {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "maia-managed-refusal-")),
  );
  roots.add(root);
  const copy = installed
    ? join(root, "node_modules", "@maiaos", "agent")
    : join(root, "agent");
  await cp(dirname(dirname(dirname(workspaceEntry()))), copy, {
    recursive: true,
  });
  return copy;
};

describe("managed Pi worker launch", () => {
  it("uses process.execPath, the canonical entry, curated environment, strict limits, and manager-owned attribution", () => {
    // Pi 0.99.2 and later read these for Anthropic workload identity federation.
    [
      "ANTHROPIC_FEDERATION_RULE_ID",
      "ANTHROPIC_IDENTITY_TOKEN_FILE",
      "ANTHROPIC_ORGANIZATION_ID",
    ].forEach((name) => {
      vi.stubEnv(name, `/ambient/${name}`);
    });
    const request = managedPiLaunchRequest({
      commandId: "command_managed_pi",
      entryPath: "/private/maia/package/managed-worker/main.js",
      sessionId: "session_managed_pi",
      workingDirectory: "/private/maia/workspace",
      workspaceId: "workspace_managed_pi",
    });

    expect(request).toMatchObject({
      arguments_: ["/private/maia/package/managed-worker/main.js"],
      environment: { ["LANG"]: "C", ["LC_ALL"]: "C" },
      executable: process.execPath,
      limits: {
        maximumMemoryBytes: 1024 * 1024 * 1024,
        maximumProcessCount: 16,
        maximumWallTimeMilliseconds: 4 * 60 * 1000,
      },
      owner: {
        commandId: "command_managed_pi",
        kind: "pi-managed-session",
        sessionId: "session_managed_pi",
        workspaceId: "workspace_managed_pi",
      },
      standardInput: "pipe",
      streamLimits: {
        maximumPendingInputBytes: 64 * 1024,
        maximumPendingOutputBytes: 256 * 1024,
      },
    });
    expect(validateProcessLaunch(request)).toBeUndefined();
    expect(request.limits.maximumWallTimeMilliseconds).toBeLessThan(
      PROVIDER_CREDENTIAL_LEASE_TTL_MS,
    );
    expect(Object.keys(request.environment).toSorted()).toEqual([
      "LANG",
      "LC_ALL",
    ]);
  });

  it("resolves an exact release-owned package closure", async () => {
    const entryUrl = import.meta.resolve("@maiaos/agent/managed-worker");
    const entryPath = new URL(entryUrl).pathname;
    const observed = inspectManagedPiWorkerArtifact({ entryPath });
    const resolved = await Effect.runPromise(
      resolveManagedPiWorkerArtifact(releaseIdentityOf(observed)),
    );

    expect(resolved).toMatchObject({
      entryPath: await realpath(entryPath),
      interpreterVersion: "24.22.1",
      packageName: "@maiaos/agent",
    });
    expect(resolved.entrySha256).toMatch(/^[0-9a-f]{64}$/u);
    expect(resolved.packageClosureSha256).toMatch(/^[0-9a-f]{64}$/u);
  });

  describe("a refusal that names its cause", () => {
    it("names a changed package and the rebuild in a source checkout", async () => {
      const failure = await refusal(otherRelease());

      expect(failure).toMatchObject({
        code: "path_invalid",
        message:
          "The managed Pi worker package no longer matches the fingerprint this Node recorded when it was built: a file of the agent package changed after the build. Rebuild the Node, then start it again: pnpm --filter @maiaos/node... build",
      });
    });

    it("names a changed package and the reinstall in an install", async () => {
      const copy = await copiedAgent(true);
      const failure = await refusal(
        otherRelease(),
        join(copy, "dist/managed-worker/main.js"),
      );

      expect(failure).toMatchObject({
        code: "path_invalid",
        message:
          "The managed Pi worker package no longer matches the fingerprint this Node recorded when it was built: the install is damaged or mixes versions. Reinstall @maiaos/node, then start the Node again.",
      });
    });

    it("names a missing artifact apart from a changed one", async () => {
      const copy = await copiedAgent(false);
      const entry = join(copy, "dist/managed-worker/main.js");
      await rm(entry);
      const failure = await refusal(otherRelease(), entry);

      expect(failure).toMatchObject({
        code: "path_invalid",
        message:
          "The packaged managed Pi worker artifact is missing. Rebuild the Node, then start it again: pnpm --filter @maiaos/node... build",
      });
    });

    it("names the rebuild for a missing artifact a checkout links through node_modules", async () => {
      const copy = await copiedAgent(false);
      await rm(join(copy, "dist/managed-worker/main.js"));
      const link = join(dirname(copy), "node", "node_modules", "@maiaos");
      await mkdir(link, { recursive: true });
      await symlink(copy, join(link, "agent"), "dir");
      const failure = await refusal(
        otherRelease(),
        join(link, "agent/dist/managed-worker/main.js"),
      );

      expect(failure).toMatchObject({
        code: "path_invalid",
        message:
          "The packaged managed Pi worker artifact is missing. Rebuild the Node, then start it again: pnpm --filter @maiaos/node... build",
      });
    });

    it.skipIf(process.getuid?.() === 0)(
      "names an artifact the Node cannot read",
      async () => {
        const copy = await copiedAgent(false);
        const entry = join(copy, "dist/managed-worker/main.js");
        await chmod(entry, 0o000);
        const failure = await refusal(undefined, entry);

        expect(failure).toMatchObject({
          code: "path_invalid",
          message:
            "The packaged managed Pi worker artifact cannot be read. Let the user who runs the Node read the managed Pi worker package, then start the Node again.",
        });
      },
    );

    it("keeps the generic refusal for any other cause", async () => {
      const failure = await refusal(undefined, "relative/managed-worker.js");

      expect(failure).toMatchObject({
        code: "path_invalid",
        message: "The packaged managed Pi worker artifact is unavailable.",
      });
    });
  });

  it("keeps the actionable refusal of the artifact check", async () => {
    const entry = fileURLToPath(
      import.meta.resolve("@maiaos/agent/managed-worker"),
    );
    const root = await realpath(
      await mkdtemp(join(tmpdir(), "maia-managed-writable-")),
    );
    roots.add(root);
    const copy = join(root, "agent");
    await cp(dirname(dirname(dirname(entry))), copy, { recursive: true });
    await chmod(join(copy, "dist"), 0o775);
    const failure = await refusal(
      undefined,
      join(copy, "dist/managed-worker/main.js"),
      join(root, "no-node.mjs"),
    );

    expect(failure).toMatchObject({
      code: "path_invalid",
      message: `The managed Pi worker package is writable by group or others, as an install under a login umask of 002 leaves it, and so is the bundled Skills CLI. Remove that access, then start the Node again: chmod -R go-w '${copy}'. A reinstall does not help: the package manager reuses the same copies.`,
    });
  });

  it.each([
    ["a pnpm global store, each package behind a symlink", pnpmGlobalStore],
    ["a pnpm project install", pnpmProject],
    ["a nested install beside another tool's package", nestedInstall],
  ])(
    "names the real folders the agent and Skills checks read in %s, and that command clears them alone",
    async (_layout, layout) => {
      const base = await realpath(
        await mkdtemp(join(tmpdir(), "maia-managed-layout-")),
      );
      roots.add(base);
      const built = await layout(base);
      const entryPath = join(built.agent, "dist/managed-worker/main.js");
      const nodeModule = join(built.node, "index.js");
      const folders = [built.agent, built.node, ...built.skills, built.other];
      await Promise.all(folders.map((folder) => chmod(folder, 0o775)));
      await chmod(join(built.node, "package.json"), 0o664);

      const named = commandFolders(
        await refusal(undefined, entryPath, nodeModule),
      );

      expect(named.toSorted()).toEqual(
        [built.agent, built.node, ...built.skills].toSorted(),
      );
      execFileSync("chmod", ["-R", "go-w", ...named]);
      expect(() => inspectManagedPiWorkerArtifact({ entryPath })).not.toThrow();
      expect(await groupWritable(built.skills)).toEqual([]);
      expect(await groupWritable([built.other])).toEqual([built.other]);
      if (built.skillsChecked) {
        expect(await skillsRefusal(nodeModule)).toBe("");
      }
    },
  );

  it("launches only through private artifact-bound manager authority", async () => {
    const entryPath = new URL(
      import.meta.resolve("@maiaos/agent/managed-worker"),
    ).pathname;
    const artifact = inspectManagedPiWorkerArtifact({ entryPath });
    const calls: unknown[] = [];
    const authorizedSpawn: ProcessResourceManagerAuthorizedSpawn = (
      request,
      authorization,
    ) => {
      calls.push({ authorization, request });
      return Effect.fail(
        new Error("stop after authority observation") as never,
      );
    };
    const manager = {
      [processResourceManagerAuthorizedSpawn]: authorizedSpawn,
      spawn: () => Effect.die("public spawn must not be used"),
    } as unknown as ProcessResourceManagerService;

    expect(hasAuthorizedSpawn(manager)).toBe(true);
    await expect(
      Effect.runPromise(
        Effect.scoped(
          acquireManagedPiWorkerSession({
            artifact,
            commandId: "command_managed_pi",
            manager,
            sessionId: "session_managed_pi",
            workingDirectory: "/private/maia/workspace",
            workspaceId: "workspace_managed_pi",
          }),
        ),
      ),
    ).rejects.toBeDefined();
    expect(calls).toEqual([
      expect.objectContaining({
        authorization: {
          managedPi: {
            artifact,
            launchRequest: expect.objectContaining({
              arguments_: [artifact.entryPath],
              executable: artifact.interpreterPath,
            }),
          },
        },
      }),
    ]);
  });

  it("creates a private deterministic Maia-owned agent directory", async () => {
    const createdRoot = await mkdtemp(join(tmpdir(), "maia-managed-pi-"));
    roots.add(createdRoot);
    await chmod(createdRoot, 0o700);
    const root = await realpath(createdRoot);
    const first = await Effect.runPromise(
      prepareManagedPiAgentDirectory(root, "session_private_agent"),
    );
    const second = await Effect.runPromise(
      prepareManagedPiAgentDirectory(root, "session_private_agent"),
    );

    expect(first).toBe(second);
    expect(await realpath(first)).toBe(first);
    const metadata = await stat(first);
    expect(metadata.mode & 0o077).toBe(0);
    expect(
      first.startsWith(join(root, "harness", "pi-managed", "agents")),
    ).toBe(true);
  });

  it("derives stable Maia-owned runtime identities without worker state", () => {
    const first = managedPiRuntimeIdentity("session_stable");
    expect(managedPiRuntimeIdentity("session_stable")).toEqual(first);
    expect(managedPiRuntimeIdentity("session_other")).not.toEqual(first);
    expect(first).toEqual({
      runtimeSessionId: "session_stable",
      runtimeThreadId: "session_stable",
    });
  });
});
