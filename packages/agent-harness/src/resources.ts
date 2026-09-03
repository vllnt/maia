import { createHash } from "node:crypto";
import { access, lstat, readdir, readFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

import { Effect } from "effect";

const DIGEST_PATTERN = /^sha256:[a-f0-9]{64}$/u;
const CONFIG_PATH = join(".maia", "maia.json");

type PinnedResource = {
  readonly path: string;
  readonly sha256: string;
};

type AgentConfig = {
  readonly extensionRoot?: string;
  readonly extensions: readonly PinnedResource[];
  readonly skills: readonly PinnedResource[];
};

export type ResolveAgentResourcePlanOptions = {
  readonly extensions?: boolean;
};

export type AgentResourcePlan = {
  readonly agentsFiles: readonly {
    readonly content: string;
    readonly path: string;
  }[];
  readonly extensionPaths: readonly string[];
  readonly projectRoot?: string;
  readonly skillPaths: readonly string[];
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

const isWithin = (parent: string, target: string): boolean => {
  const path = relative(parent, target);
  return path === "" || (!path.startsWith(`..${sep}`) && path !== "..");
};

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

const requireAgentResources = (
  root: object,
  includeExtensions: boolean,
): object => {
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
  const resources = requireRecord(
    Reflect.get(agent, "resources"),
    "The agent resource configuration is missing.",
  );
  if (
    includeExtensions &&
    Reflect.get(resources, "extensionPolicy") !== "explicit"
  ) {
    throw new AgentResourceError(
      "Project extensions must use explicit policy.",
    );
  }
  return resources;
};

const parseAgentConfig = (
  input: unknown,
  includeExtensions: boolean,
): AgentConfig => {
  const root = requireRecord(input, ".maia/maia.json must contain an object.");
  if (Reflect.get(root, "schemaVersion") !== 1) {
    throw new AgentResourceError(".maia/maia.json has an unsupported schema.");
  }
  const resources = requireAgentResources(root, includeExtensions);
  return {
    ...(includeExtensions
      ? {
          extensionRoot: requireRelativePath(
            Reflect.get(resources, "extensionRoot"),
            "agent.resources.extensionRoot",
          ),
        }
      : {}),
    extensions: includeExtensions
      ? parsePinnedResources(
          Reflect.get(resources, "extensions"),
          "agent.resources.extensions",
        )
      : [],
    skills: parsePinnedResources(
      Reflect.get(resources, "skills"),
      "agent.resources.skills",
    ),
  };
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

const readAgentsFile = async (directory: string) => {
  const path = join(directory, "AGENTS.md");
  return (await exists(path))
    ? { content: await readFile(path, "utf8"), path }
    : undefined;
};

const loadAgentsFiles = async (
  cwd: string,
  contextRoot: string,
): Promise<AgentResourcePlan["agentsFiles"]> => {
  const directories = contextDirectories(resolve(cwd), contextRoot);
  const files = await Promise.all(directories.map(readAgentsFile));
  return files.filter((file) => file !== undefined);
};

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

const readAgentConfig = async (
  projectRoot: string,
  includeExtensions: boolean,
): Promise<AgentConfig> => {
  const configPath = join(projectRoot, CONFIG_PATH);
  try {
    return parseAgentConfig(
      JSON.parse(await readFile(configPath, "utf8")),
      includeExtensions,
    );
  } catch (error) {
    if (error instanceof AgentResourceError) throw error;
    throw new AgentResourceError(`${configPath} is not valid JSON.`);
  }
};

const resolveExtensionPaths = async (
  maiaRoot: string,
  config: AgentConfig,
): Promise<readonly string[]> => {
  if (config.extensionRoot === undefined) return [];
  const extensionRoot = resolve(maiaRoot, config.extensionRoot);
  if (!isWithin(maiaRoot, extensionRoot)) {
    throw new AgentResourceError("The project extension root escapes .maia.");
  }
  return verifyPinnedResources(
    extensionRoot,
    config.extensions,
    "Project extension",
  );
};

const resolveConfiguredPlan = async (
  cwd: string,
  projectRoot: string,
  includeExtensions: boolean,
): Promise<AgentResourcePlan> => {
  const config = await readAgentConfig(projectRoot, includeExtensions);
  const maiaRoot = join(projectRoot, ".maia");
  return {
    agentsFiles: await loadAgentsFiles(cwd, projectRoot),
    extensionPaths: await resolveExtensionPaths(maiaRoot, config),
    projectRoot,
    skillPaths: await verifyPinnedResources(
      maiaRoot,
      config.skills,
      "Project skill",
    ),
  };
};

const resolveAgentResourcePlanPromise = async (
  cwd: string,
  options: ResolveAgentResourcePlanOptions,
): Promise<AgentResourcePlan> => {
  const normalizedCwd = resolve(cwd);
  const projectRoot = await findProjectRoot(normalizedCwd);
  if (projectRoot !== undefined) {
    return resolveConfiguredPlan(
      normalizedCwd,
      projectRoot,
      options.extensions !== false,
    );
  }
  const contextRoot = await findContextRoot(normalizedCwd, projectRoot);
  return {
    agentsFiles: await loadAgentsFiles(normalizedCwd, contextRoot),
    extensionPaths: [],
    skillPaths: [],
  };
};

export const resolveAgentResourcePlan = (
  cwd: string,
  options: ResolveAgentResourcePlanOptions = {},
) =>
  Effect.tryPromise({
    catch: (error) =>
      error instanceof AgentResourceError
        ? error
        : new AgentResourceError("Maia agent resources could not be loaded."),
    try: () => resolveAgentResourcePlanPromise(cwd, options),
  });
