import { createHash } from "node:crypto";
import { dirname, join, resolve } from "node:path";

import {
  configProfileNameSchema,
  DEFAULT_MAIA_CONFIG,
  MAIA_CONFIG_VERSION,
  type MaiaConfigDocument,
  maiaConfigDocumentSchema,
} from "@maiaos/protocol";
import { Context, Effect, Layer, Predicate } from "effect";

import {
  asNodeRuntimeError,
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../runtime/errors/index.js";

import {
  type ConfigurationDocumentRole,
  verifyConfigurationDocumentRole,
} from "./document-role.js";
import {
  type ConfigurationRoot,
  discoverProjectConfigurationRoot,
  discoverUserConfigurationRoot,
  readConfigurationFile,
} from "./filesystem.js";
import type {
  ConfigurationProvenance,
  ConfigurationResolutionInput,
  ConfigurationSource,
  ConfigurationTrust,
  ParsedConfigurationFile,
  ResolvedConfiguration,
} from "./model.js";
import { parseConfigurationDocument } from "./parser.js";
import { configurationPolicy } from "./policy.js";
import { restoreUserConfiguration, writeUserConfiguration } from "./writer.js";

type LoadState = {
  aggregateBytes: number;
  readonly seenPaths: Set<string>;
};

type LoadInput = {
  readonly depth: number;
  readonly filePath: string;
  readonly optional: boolean;
  readonly role: ConfigurationDocumentRole;
  readonly root: ConfigurationRoot;
  readonly state: LoadState;
};

type LoadedEntry = {
  readonly documents: readonly ParsedConfigurationFile[];
  readonly rootDocument?: ParsedConfigurationFile;
};

type LoadEntryInput = {
  readonly relativePath: string;
  readonly role: ConfigurationDocumentRole;
  readonly root?: ConfigurationRoot;
  readonly state: LoadState;
};

type MergeState = {
  priority: number;
  readonly provenance: Record<string, ConfigurationProvenance[]>;
  value: unknown;
};

type MergeSourceInput = {
  readonly document: MaiaConfigDocument;
  readonly sourceDigest: string;
  readonly sourcePath: string;
  readonly state: MergeState;
  readonly trust: ConfigurationTrust;
};

type MergeValueInput = {
  readonly current: unknown;
  readonly next: unknown;
  readonly pointer: string;
  readonly source: ConfigurationProvenance;
  readonly state: MergeState;
};

type ResolutionRoots = {
  readonly project?: ConfigurationRoot;
  readonly user?: ConfigurationRoot;
};

const digestValue = (value: unknown): string =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");

const preserveConfigurationError = (error: unknown): NodeRuntimeError =>
  asNodeRuntimeError(
    error,
    "configuration_invalid",
    "The Maia configuration could not be resolved.",
  );

const includeRole = (
  role: ConfigurationDocumentRole,
): ConfigurationDocumentRole =>
  role.startsWith("project") ? "project-include" : "user-include";

const registerFile = (
  state: LoadState,
  file: ParsedConfigurationFile,
): void => {
  if (state.seenPaths.has(file.path)) {
    throw makeNodeRuntimeError(
      "configuration_invalid",
      "The Maia configuration repeats a file or contains an include cycle.",
    );
  }
  if (state.seenPaths.size >= configurationPolicy.maximumFiles) {
    throw makeNodeRuntimeError(
      "configuration_invalid",
      "The Maia configuration exceeds its file-count limit.",
    );
  }
  state.aggregateBytes += file.bytes;
  if (state.aggregateBytes > configurationPolicy.maximumAggregateBytes) {
    throw makeNodeRuntimeError(
      "configuration_invalid",
      "The Maia configuration exceeds its aggregate byte limit.",
    );
  }
  state.seenPaths.add(file.path);
};

const readAndParse = Effect.fn("NodeConfiguration.readAndParse")(function* (
  input: LoadInput,
): Effect.fn.Return<ParsedConfigurationFile | undefined, NodeRuntimeError> {
  const read = yield* Effect.tryPromise({
    catch: preserveConfigurationError,
    try: () =>
      readConfigurationFile({
        filePath: input.filePath,
        optional: input.optional,
        ...input.root,
      }),
  });
  if (read === undefined) return;
  const document = yield* Effect.try({
    catch: preserveConfigurationError,
    try: () => parseConfigurationDocument(read.text),
  });
  verifyConfigurationDocumentRole(document, input.role);
  const file = {
    bytes: read.bytes,
    digest: read.digest,
    document,
    path: read.path,
    trust: input.root.trust,
  } satisfies ParsedConfigurationFile;
  registerFile(input.state, file);
  return file;
});

const loadFile: (
  input: LoadInput,
) => Effect.Effect<readonly ParsedConfigurationFile[], NodeRuntimeError> =
  Effect.fn("NodeConfiguration.loadFile")(function* (input) {
    if (input.depth > configurationPolicy.maximumIncludeDepth) {
      return yield* Effect.fail(
        makeNodeRuntimeError(
          "configuration_invalid",
          "The Maia configuration exceeds its include-depth limit.",
        ),
      );
    }
    const file = yield* readAndParse(input);
    if (file === undefined) return [];
    const includes = yield* Effect.forEach(
      file.document.include ?? [],
      (path) =>
        loadFile({
          ...input,
          depth: input.depth + 1,
          filePath: resolve(dirname(file.path), path),
          optional: false,
          role: includeRole(input.role),
        }),
      { concurrency: 1 },
    );
    return [...includes.flat(), file];
  });

const loadEntry = Effect.fn("NodeConfiguration.loadEntry")(function* (
  input: LoadEntryInput,
): Effect.fn.Return<LoadedEntry, NodeRuntimeError> {
  const { relativePath, role, root, state } = input;
  if (root === undefined) return { documents: [] };
  const documents = yield* loadFile({
    depth: 0,
    filePath: join(root.path, relativePath),
    optional: true,
    role,
    root,
    state,
  });
  const rootDocument = documents.at(-1);
  return rootDocument === undefined
    ? { documents }
    : { documents, rootDocument };
});

const escapePointer = (segment: string): string =>
  segment.replaceAll("~", "~0").replaceAll("/", "~1");

const childPointer = (parent: string, segment: string): string =>
  `${parent}/${escapePointer(segment)}`;

const recordProvenance = (
  state: MergeState,
  pointer: string,
  source: ConfigurationProvenance,
): void => {
  const history = state.provenance[pointer] ?? [];
  state.provenance[pointer] = [...history, source];
};

const mergeValue = (input: MergeValueInput): unknown => {
  const { current, next, pointer, source, state } = input;
  recordProvenance(state, pointer, source);
  if (!Predicate.isObject(next)) return structuredClone(next);
  const output: Record<PropertyKey, unknown> = Predicate.isObject(current)
    ? { ...current }
    : {};
  return Object.entries(next).reduce<Record<PropertyKey, unknown>>(
    (merged, [key, value]) => {
      if (key === "include") return merged;
      merged[key] = mergeValue({
        current: merged[key],
        next: value,
        pointer: childPointer(pointer, key),
        source: {
          ...source,
          sourcePointer: childPointer(source.sourcePointer, key),
        },
        state,
      });
      return merged;
    },
    output,
  );
};

const mergeSource = (input: MergeSourceInput): void => {
  const { document, sourceDigest, sourcePath, state, trust } = input;
  const source = {
    priority: state.priority,
    sourceDigest,
    sourcePath,
    sourcePointer: "",
    trust,
  } satisfies ConfigurationProvenance;
  state.value = mergeValue({
    current: state.value,
    next: document,
    pointer: "",
    source,
    state,
  });
  state.priority += 1;
};

const makeMergeState = (): MergeState => {
  const state: MergeState = { priority: 0, provenance: {}, value: {} };
  mergeSource({
    document: DEFAULT_MAIA_CONFIG,
    sourceDigest: digestValue(DEFAULT_MAIA_CONFIG),
    sourcePath: "<schema-defaults>",
    state,
    trust: "default",
  });
  return state;
};

const mergeOperationOverrides = (
  state: MergeState,
  operationOverrides?: MaiaConfigDocument,
): void => {
  if (operationOverrides === undefined) return;
  verifyConfigurationDocumentRole(operationOverrides, "operation");
  mergeSource({
    document: operationOverrides,
    sourceDigest: digestValue(operationOverrides),
    sourcePath: "<operation-overrides>",
    state,
    trust: "operation",
  });
};

const mergeConfiguration = (
  documents: readonly ParsedConfigurationFile[],
  operationOverrides?: MaiaConfigDocument,
): Pick<ResolvedConfiguration, "provenance" | "value"> => {
  const state = makeMergeState();
  documents.forEach((file) => {
    mergeSource({
      document: file.document,
      sourceDigest: file.digest,
      sourcePath: file.path,
      state,
      trust: file.trust,
    });
  });
  mergeOperationOverrides(state, operationOverrides);
  return {
    provenance: state.provenance,
    value: maiaConfigDocumentSchema.parse(state.value),
  };
};

const selectProfile = (
  explicitProfile: string | undefined,
  userBase: LoadedEntry,
): string => {
  const selected =
    explicitProfile ??
    userBase.rootDocument?.document.activeProfile ??
    "default";
  const result = configProfileNameSchema.safeParse(selected);
  if (!result.success) {
    throw makeNodeRuntimeError(
      "configuration_invalid",
      "The selected Maia configuration profile is invalid.",
    );
  }
  return result.data;
};

const discoverRoots = (input: ConfigurationResolutionInput) =>
  Effect.tryPromise({
    catch: preserveConfigurationError,
    try: async () => {
      const user = await discoverUserConfigurationRoot(
        input.canonicalUserRoot,
        input.userAliases ?? [],
      );
      const project =
        input.projectRoot === undefined
          ? undefined
          : await discoverProjectConfigurationRoot(input.projectRoot);
      return {
        ...(project === undefined ? {} : { project }),
        ...(user === undefined ? {} : { user }),
      } satisfies ResolutionRoots;
    },
  });

type LoadedConfigurationDocuments = {
  readonly activeProfile: string;
  readonly documents: readonly ParsedConfigurationFile[];
};

type ProfileEntryInput = {
  readonly activeProfile: string;
  readonly roots: ResolutionRoots;
  readonly state: LoadState;
};

const loadProfileEntries = (input: ProfileEntryInput) =>
  Effect.all(
    [
      loadEntry({
        relativePath: join("profiles", `${input.activeProfile}.jsonc`),
        role: "user-profile",
        ...(input.roots.user === undefined ? {} : { root: input.roots.user }),
        state: input.state,
      }),
      loadEntry({
        relativePath: "config.jsonc",
        role: "project-base",
        ...(input.roots.project === undefined
          ? {}
          : { root: input.roots.project }),
        state: input.state,
      }),
      loadEntry({
        relativePath: join("profiles", `${input.activeProfile}.jsonc`),
        role: "project-profile",
        ...(input.roots.project === undefined
          ? {}
          : { root: input.roots.project }),
        state: input.state,
      }),
    ],
    { concurrency: 1 },
  );

const loadConfiguredDocuments = Effect.fn("NodeConfiguration.loadDocuments")(
  function* (
    roots: ResolutionRoots,
    input: ConfigurationResolutionInput,
  ): Effect.fn.Return<LoadedConfigurationDocuments, NodeRuntimeError> {
    const state: LoadState = { aggregateBytes: 0, seenPaths: new Set() };
    const userBase = yield* loadEntry({
      relativePath: "config.jsonc",
      role: "user-base",
      ...(roots.user === undefined ? {} : { root: roots.user }),
      state,
    });
    const activeProfile = selectProfile(input.explicitProfile, userBase);
    const entries = yield* loadProfileEntries({ activeProfile, roots, state });
    return {
      activeProfile,
      documents: [userBase, ...entries].flatMap((entry) => entry.documents),
    };
  },
);

export const resolveConfiguration = Effect.fn("NodeConfiguration.resolve")(
  function* (
    input: ConfigurationResolutionInput,
  ): Effect.fn.Return<ResolvedConfiguration, NodeRuntimeError> {
    const roots = yield* discoverRoots(input);
    const loaded = yield* loadConfiguredDocuments(roots, input);
    const merged = yield* Effect.try({
      catch: preserveConfigurationError,
      try: () => mergeConfiguration(loaded.documents, input.operationOverrides),
    });
    const sources: readonly ConfigurationSource[] = loaded.documents;
    return {
      activeProfile: loaded.activeProfile,
      digest: digestValue(merged.value),
      provenance: merged.provenance,
      sources,
      value: merged.value,
      version: MAIA_CONFIG_VERSION,
    };
  },
);

export class NodeConfiguration extends Context.Service<
  NodeConfiguration,
  {
    readonly resolve: typeof resolveConfiguration;
    readonly restoreUser: typeof restoreUserConfiguration;
    readonly writeUser: typeof writeUserConfiguration;
  }
>()("@maiaos/node/configuration/NodeConfiguration") {
  static readonly layer = Layer.succeed(
    NodeConfiguration,
    NodeConfiguration.of({
      resolve: resolveConfiguration,
      restoreUser: restoreUserConfiguration,
      writeUser: writeUserConfiguration,
    }),
  );
}
