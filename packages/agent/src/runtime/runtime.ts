import { join } from "node:path";

import {
  createAgentSessionFromServices,
  type CreateAgentSessionRuntimeFactory,
  createAgentSessionServices,
  ModelRuntime,
  type SessionManager,
  type SessionStartEvent,
  SettingsManager,
} from "@earendil-works/pi-coding-agent";
import { Effect, Option } from "effect";

import {
  createMemoryCredentials,
  type MaiaAgentProviderCredential,
} from "../auth/index.js";
import { makeGoalExtension } from "../extensions/goal/index.js";
import { processExtension } from "../extensions/process/index.js";
import { safetyExtension } from "../extensions/safety/index.js";
import { makeTasksExtension } from "../extensions/tasks/index.js";
import { resolveAgentResourcePlan } from "../resources/index.js";

import {
  bindMaiaOwnedPiAgentDirectory,
  enforcePiStartupNetworkPolicy,
} from "./startup-network-policy.js";

export type { MaiaAgentProviderCredential } from "../auth/index.js";

export type MaiaAgentThinkingLevel =
  "high" | "low" | "medium" | "minimal" | "off" | "xhigh";

export type CreateMaiaAgentSessionInput = {
  readonly agentDirectory: string;
  readonly authPath?: string;
  readonly cwd: string;
  readonly durableSessionId?: string;
  readonly extensionFlagValues?: ReadonlyMap<string, boolean | string>;
  readonly extensionPaths?: readonly string[];
  readonly model?: string;
  readonly noExtensions?: boolean;
  readonly persistAuth?: boolean;
  readonly providerCredential?: MaiaAgentProviderCredential;
  readonly sessionManager: SessionManager;
  readonly sessionStartEvent?: SessionStartEvent;
  readonly thinkingLevel?: MaiaAgentThinkingLevel;
  readonly verbose?: boolean;
};

const resolveModel = (runtime: ModelRuntime, model: string | undefined) => {
  if (model === undefined) return;
  const separator = model.indexOf("/");
  if (separator < 1 || separator === model.length - 1) {
    throw new Error("The model must use <provider/model> format.");
  }
  const resolved = runtime.getModel(
    model.slice(0, separator),
    model.slice(separator + 1),
  );
  if (resolved === undefined) throw new Error(`Unknown Pi model: ${model}`);
  return resolved;
};

const kernelExtensionFactories = (
  stateRoot: string,
  durableSessionId: string | undefined,
) => [
  safetyExtension,
  makeTasksExtension(stateRoot, durableSessionId),
  makeGoalExtension(stateRoot, durableSessionId),
  processExtension,
];

// Pi discovers nothing on its own: no extensions (its built-ins included),
// Skills, prompt templates, themes or context files. In-memory settings trust
// the project, so Pi would also take .pi/SYSTEM.md and .pi/APPEND_SYSTEM.md
// from the working directory (or SYSTEM.md from the agent directory); without
// them Pi uses its own prompt.
const withoutDiscoveredResources = {
  appendSystemPromptOverride: () => [],
  noContextFiles: true,
  noExtensions: true,
  noPromptTemplates: true,
  noSkills: true,
  noThemes: true,
  systemPromptOverride: () => Option.getOrUndefined(Option.none<string>()),
};

const resourceLoaderOptions = async (
  input: Pick<
    CreateMaiaAgentSessionInput,
    "cwd" | "durableSessionId" | "extensionPaths" | "noExtensions"
  >,
  stateRoot: string,
) => {
  const resources = await Effect.runPromise(
    resolveAgentResourcePlan(input.cwd, {
      extensions: input.noExtensions !== true,
    }),
  );
  return {
    additionalExtensionPaths: [
      ...resources.extensionPaths,
      ...(input.extensionPaths ?? []),
    ],
    additionalSkillPaths: [...resources.skillPaths],
    agentsFilesOverride: () => ({ agentsFiles: [...resources.agentsFiles] }),
    extensionFactories: kernelExtensionFactories(
      stateRoot,
      input.durableSessionId,
    ),
    ...withoutDiscoveredResources,
  };
};

const createModelRuntime = (input: CreateMaiaAgentSessionInput) => {
  const modelsPath = join(input.agentDirectory, "models.json");
  if (input.persistAuth === true && input.providerCredential === undefined) {
    if (input.authPath === undefined) {
      throw new TypeError("persistAuth requires authPath.");
    }
    return ModelRuntime.create({
      allowModelNetwork: false,
      authPath: input.authPath,
      modelsPath,
      refreshOnCreate: false,
    });
  }
  return ModelRuntime.create({
    allowModelNetwork: false,
    credentials: createMemoryCredentials(input.providerCredential),
    modelsPath,
    refreshOnCreate: false,
  });
};

const createRuntimeServices = async (input: CreateMaiaAgentSessionInput) => {
  const modelRuntime = await createModelRuntime(input);
  const services = await createAgentSessionServices({
    agentDir: input.agentDirectory,
    cwd: input.cwd,
    modelRuntime,
    ...(input.extensionFlagValues === undefined
      ? {}
      : { extensionFlagValues: new Map(input.extensionFlagValues) }),
    resourceLoaderOptions: await resourceLoaderOptions(
      input,
      join(input.agentDirectory, "state"),
    ),
    settingsManager: SettingsManager.inMemory({
      cacheWarming: "off",
      enableInstallTelemetry: false,
      quietStartup: input.verbose !== true,
    }),
  });
  const fatal = services.diagnostics.find(({ type }) => type === "error");
  if (fatal !== undefined) throw new Error(fatal.message);
  return services;
};

export const createMaiaAgentSession = async (
  input: CreateMaiaAgentSessionInput,
) => {
  bindMaiaOwnedPiAgentDirectory(input.agentDirectory);
  enforcePiStartupNetworkPolicy();
  const services = await createRuntimeServices(input);
  const result = await createAgentSessionFromServices({
    ...(input.model === undefined
      ? {}
      : { model: resolveModel(services.modelRuntime, input.model) }),
    services,
    sessionManager: input.sessionManager,
    ...(input.sessionStartEvent === undefined
      ? {}
      : { sessionStartEvent: input.sessionStartEvent }),
    ...(input.thinkingLevel === undefined
      ? {}
      : { thinkingLevel: input.thinkingLevel }),
  });
  const errors = result.extensionsResult.errors;
  if (errors.length > 0) {
    throw new Error(
      `Pi extension loading failed: ${errors
        .map(({ error, path }) => `${path}: ${error}`)
        .join("; ")}`,
    );
  }
  return { ...result, diagnostics: services.diagnostics, services };
};

export const createMaiaAgentRuntimeFactory =
  (
    options: Omit<
      CreateMaiaAgentSessionInput,
      "agentDirectory" | "cwd" | "sessionManager" | "sessionStartEvent"
    >,
  ): CreateAgentSessionRuntimeFactory =>
  (input) =>
    createMaiaAgentSession({
      ...options,
      agentDirectory: input.agentDir,
      cwd: input.cwd,
      sessionManager: input.sessionManager,
      ...(input.sessionStartEvent === undefined
        ? {}
        : { sessionStartEvent: input.sessionStartEvent }),
    });
