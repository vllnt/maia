import { createHash } from "node:crypto";
import { access, lstat, readdir, readFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

import { Effect } from "effect";

import {
  type AgentsFile,
  type AgentsFileError,
  isWithin,
  MAX_AGENTS_FILE_BYTES,
  readAgentsFiles,
} from "./agents-files.js";

const DIGEST_PATTERN = /^sha256:[a-f0-9]{64}$/u;
const CONFIG_PATH = join(".maia", "maia.json");

type PinnedResource = {
  readonly path: string;
  readonly sha256: string;
};

/**
 * What a project contributes to `maia agent`: its `AGENTS.md` files and its
 * digest-pinned Skills. A project names no extension; a person does, with
 * `--extension <path>`.
 */
export type AgentResourcePlan = {
  readonly agentsFiles: readonly AgentsFile[];
  readonly projectRoot?: string;
  readonly skillPaths: readonly string[];
};

/** The plan before its `AGENTS.md` files, with the root those files stay inside. */
type PinnedPlan = Omit<AgentResourcePlan, "agentsFiles"> & {
  readonly contextRoot: string;
};

export class AgentResourceError extends Error {
  public readonly _tag = "AgentResourceError";

  public constructor(message: string) {
    super(message);
    this.name = "AgentResourceError";
  }
}

const exists = async (path: string): Promise<boolean> =>
  access(path).then(
    () => true,
    () => false,
  );

const requireRelativePath = (value: unknown, label: string): string => {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    isAbsolute(value) ||
    value.split(/[\\/]/u).includes("..")
  ) {
    throw new AgentResourceError(`${label} must be a safe relative path.`);
  }
  return value;
};

const parsePinnedResources = (
  value: unknown,
  label: string,
): readonly PinnedResource[] => {
  if (!Array.isArray(value)) {
    throw new AgentResourceError(`${label} must be an array.`);
  }
  return value.map((entry, index) => {
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
      throw new AgentResourceError(`${label}[${String(index)}] is invalid.`);
    }
    const path = Reflect.get(entry, "path");
    const sha256 = Reflect.get(entry, "sha256");
    if (typeof sha256 !== "string" || !DIGEST_PATTERN.test(sha256)) {
      throw new AgentResourceError(
        `${label}[${String(index)}].sha256 must be a sha256 digest.`,
      );
    }
    return {
      path: requireRelativePath(path, `${label}[${String(index)}].path`),
      sha256,
    };
  });
};

const requireRecord = (value: unknown, message: string): object => {
  if (typeof value === "object" && value !== null && !Array.isArray(value)) {
    return value;
  }
  throw new AgentResourceError(message);
};

const requireAgentResources = (root: object): object => {
  const agent = requireRecord(
    Reflect.get(root, "agent"),
    ".maia/maia.json has an unsupported schema.",
  );
  if (
    Reflect.get(agent, "runtime") !== "pi" ||
    Reflect.get(agent, "transport") !== "managed"
  ) {
    throw new AgentResourceError(
      ".maia/maia.json must select the managed Pi agent runtime.",
    );
  }
  return requireRecord(
    Reflect.get(agent, "resources"),
    "The agent resource configuration is missing.",
  );
};

/** The Skills `.maia/maia.json` pins. Nothing reads another resource key. */
const parsePinnedSkills = (input: unknown): readonly PinnedResource[] => {
  const root = requireRecord(input, ".maia/maia.json must contain an object.");
  if (Reflect.get(root, "schemaVersion") !== 1) {
    throw new AgentResourceError(".maia/maia.json has an unsupported schema.");
  }
  return parsePinnedResources(
    Reflect.get(requireAgentResources(root), "skills"),
    "agent.resources.skills",
  );
};

const digestDirectory = async (
  hash: ReturnType<typeof createHash>,
  root: string,
  path: string,
): Promise<void> => {
  const directoryEntries = await readdir(path);
  await directoryEntries
    .toSorted()
    .reduce(
      (pending, entry) =>
        pending.then(() => addDigestFile(hash, root, join(path, entry))),
      Promise.resolve(),
    );
};

const addDigestFile = async (
  hash: ReturnType<typeof createHash>,
  root: string,
  path: string,
): Promise<void> => {
  const statistics = await lstat(path);
  if (statistics.isSymbolicLink()) {
    throw new AgentResourceError(
      `Pinned resources may not contain symbolic links: ${path}`,
    );
  }
  if (statistics.isDirectory()) return digestDirectory(hash, root, path);
  if (!statistics.isFile()) {
    throw new AgentResourceError(
      `Pinned resources must contain only directories and regular files: ${path}`,
    );
  }
  const content = await readFile(path);
  const name = relative(root, path).replaceAll(sep, "/") || ".";
  hash.update(`${name}\0${String(content.byteLength)}\0`);
  hash.update(content);
};

export const digestAgentResource = async (path: string): Promise<string> => {
  const absolutePath = resolve(path);
  const hash = createHash("sha256");
  await addDigestFile(hash, absolutePath, absolutePath);
  return `sha256:${hash.digest("hex")}`;
};

const findAncestor = async (
  current: string,
  marker: string,
): Promise<string | undefined> => {
  if (await exists(join(current, marker))) return current;
  const parent = dirname(current);
  return parent === current ? undefined : findAncestor(parent, marker);
};

const findProjectRoot = (cwd: string): Promise<string | undefined> =>
  findAncestor(resolve(cwd), CONFIG_PATH);

const findContextRoot = async (
  cwd: string,
  projectRoot: string | undefined,
): Promise<string> =>
  projectRoot ?? (await findAncestor(resolve(cwd), ".git")) ?? resolve(cwd);

const contextDirectories = (
  current: string,
  root: string,
): readonly string[] =>
  current === root
    ? [root]
    : [...contextDirectories(dirname(current), root), current];

const verifyPinnedResource = async (
  root: string,
  resource: PinnedResource,
  label: string,
): Promise<string> => {
  const path = resolve(root, resource.path);
  if (!isWithin(root, path)) {
    throw new AgentResourceError(`${label} escapes its configured root.`);
  }
  const digest = await digestAgentResource(path).catch((error: unknown) => {
    if (error instanceof AgentResourceError) throw error;
    throw new AgentResourceError(`${label} cannot be read: ${path}`);
  });
  if (digest !== resource.sha256) {
    throw new AgentResourceError(
      `${label} digest mismatch for '${resource.path}': expected ${resource.sha256}, received ${digest}.`,
    );
  }
  return path;
};

const verifyPinnedResources = (
  root: string,
  resources: readonly PinnedResource[],
  label: string,
): Promise<readonly string[]> =>
  Promise.all(
    resources.map((resource) => verifyPinnedResource(root, resource, label)),
  );

const readPinnedSkills = async (
  projectRoot: string,
): Promise<readonly PinnedResource[]> => {
  const configPath = join(projectRoot, CONFIG_PATH);
  try {
    return parsePinnedSkills(JSON.parse(await readFile(configPath, "utf8")));
  } catch (error) {
    if (error instanceof AgentResourceError) throw error;
    throw new AgentResourceError(`${configPath} is not valid JSON.`);
  }
};

const resolveConfiguredPlan = async (
  projectRoot: string,
): Promise<PinnedPlan> => ({
  contextRoot: projectRoot,
  projectRoot,
  skillPaths: await verifyPinnedResources(
    join(projectRoot, ".maia"),
    await readPinnedSkills(projectRoot),
    "Project skill",
  ),
});

const resolvePinnedPlan = async (
  normalizedCwd: string,
): Promise<PinnedPlan> => {
  const projectRoot = await findProjectRoot(normalizedCwd);
  if (projectRoot !== undefined) return resolveConfiguredPlan(projectRoot);
  return {
    contextRoot: await findContextRoot(normalizedCwd, projectRoot),
    skillPaths: [],
  };
};

const agentsFileError = ({
  path,
  reason,
}: AgentsFileError): AgentResourceError =>
  new AgentResourceError(
    reason === "outside"
      ? `AGENTS.md is reached through a link that leaves the project: ${path}`
      : `AGENTS.md is no readable regular file of at most ${String(MAX_AGENTS_FILE_BYTES)} bytes: ${path}`,
  );

/**
 * The resources one agent run loads: the pinned Skills of the project's
 * `.maia/maia.json`, and each `AGENTS.md` from the context root down to the
 * working directory. An `AGENTS.md` that a link takes outside the context
 * root fails the plan.
 */
export const resolveAgentResourcePlan = (
  cwd: string,
): Effect.Effect<AgentResourcePlan, AgentResourceError> =>
  Effect.gen(function* () {
    const normalizedCwd = resolve(cwd);
    const { contextRoot, ...pinned } = yield* Effect.tryPromise({
      catch: (error) =>
        error instanceof AgentResourceError
          ? error
          : new AgentResourceError("Maia agent resources could not be loaded."),
      try: () => resolvePinnedPlan(normalizedCwd),
    });
    const agentsFiles = yield* Effect.mapError(
      readAgentsFiles(
        contextDirectories(normalizedCwd, contextRoot),
        contextRoot,
      ),
      agentsFileError,
    );
    return { agentsFiles, ...pinned };
  });
