import { Buffer } from "node:buffer";
import console from "node:console";
import { existsSync, lstatSync, readFileSync } from "node:fs";
import { builtinModules } from "node:module";
import { posix, resolve } from "node:path";
import process from "node:process";

import ts from "typescript";
import {
  isAlias,
  isMap,
  isScalar,
  isSeq,
  parseAllDocuments,
  visit,
} from "yaml";

import { isDirectRun, repositoryRoot } from "../dev/environment.mjs";
import { checkEffectBoundaries } from "../eslint/effect-boundaries/index.mjs";
import {
  checkSourceOrganizationBaseline,
  listSourcePaths,
} from "../eslint/source-organization/index.mjs";
import { checkTestQuality } from "../eslint/test-quality/index.mjs";
import {
  eslintRuns,
  lintRunsCover,
  unreadableLintWords,
} from "../hooks/lint-coverage.mjs";
import { readStagedFiles } from "../hooks/staged-files.mjs";
import { runChecked } from "../lib/process.mjs";

import { checkDependencyGraph } from "./dependency-graph.mjs";
import { checkExtensionFiles } from "./extension-files.mjs";
import { findFrenchWords } from "./french-words.mjs";
import { checkPackageOwnership } from "./package-ownership.mjs";
import { checkReachableFiles } from "./reachable-files.mjs";
import { checkComparisonBase } from "./shrink-only.mjs";
import { inspectTestGit } from "./test-git-policy.mjs";

const configPattern = /(?:^|\/)eslint\.config\.(?:[cm]?[jt]s)$/u;
const sourcePattern = /\.(?:[cm]?[jt]sx?)$/u;
const manifestPattern =
  /^(?:(?:apps|packages|services)\/[^/]+|extensions)\/package\.json$/u;
const projectConfigPattern = /(?:^|\/)tsconfig(?:\.[a-z]+)?\.json$/u;
const disabledTypeCheckPattern =
  /"(exactOptionalPropertyTypes|noFallthroughCasesInSwitch|noImplicitOverride|noImplicitReturns)"\s*:\s*false/gu;
const workflowPattern = /^\.github\/workflows\/[^/]+\.ya?ml$/u;
const actionManifestPattern = /(?:^|\/)action\.ya?ml$/u;
const genericSourceRootPattern =
  /^(?:(?:apps|packages|services)\/[^/]+\/src|extensions\/[^/]+\/[^/]+)\/(?:common|constants|helpers|shared|types|utils)(?:\/.*)?(?:\.d)?\.(?:[cm]?[jt]sx?)$/iu;
const protocolRuntimeSourcePattern =
  /^packages\/protocol\/src\/(?!.*\.(?:spec|test)\.)[^/].*\.(?:[cm]?[jt]s)$/u;
const workspaceSourcePattern =
  /^(?:(?:apps|packages|services)\/[^/]+\/src|extensions\/[^/]+\/[^/]+)\/.*\.(?:[cm]?[jt]sx?)$/u;
const clientRendererSourcePattern =
  /^apps\/client\/src\/.*\.(?:[cm]?[jt]sx?)$/u;
const clientDesktopEdgeSourcePattern =
  /^apps\/client\/src\/platform\/desktop\/.*\.(?:[cm]?[jt]sx?)$/u;
const clientSharedUiSourcePattern =
  /^apps\/client\/src\/ui\/.*\.(?:[cm]?[jt]sx?)$/u;
const englishTextPattern = /\.(?:html|jsonc?|mdx?|toml|txt|ya?ml)$/u;
const immutableActionPattern = /^[^@\s]+@[0-9a-f]{40}$/u;
const immutableContainerActionPattern =
  /^docker:\/\/[^@\s]+@sha256:[0-9a-f]{64}$/u;
const immutableContainerImagePattern = /^[^@\s]+@sha256:[0-9a-f]{64}$/u;
const zodPackageAliasPattern = /^npm:zod(?:@|$)/u;
/**
 * The one exception to the Zod ban: the web app's UI spec adapter hands
 * json-render the Zod schemas it generates from Effect Schema. The
 * adapter's own files may import Zod, and the web manifest alone may
 * declare it, at this exact version, in `dependencies`.
 */
const zodAdapterSourcePattern = /^apps\/web\/src\/spec\/[^/]+\.tsx?$/u;
const zodAdapterManifest = { path: "apps/web/package.json", version: "4.6.7" };
const tscCommandPattern = /(?:^|[\s&;|(/])tsc(?=$|[\s&;|)])/u;
const typeScriptPackageNames = ["typescript", "@typescript/native"];
const typeScriptApiAliasPrefix = "npm:@typescript/typescript6@";
const typeScriptCompilerAliasPrefix = "npm:typescript@7.";
const localDockerfilePattern =
  /^(?!\/)(?!.*(?:^|\/)\.\.(?:\/|$))(?:.*\/)?Dockerfile$/u;
/** A workflow or action file; ci.yml, the largest, holds every required job. */
const maximumActionPolicyBytes = 80 * 1024;
const maximumPolicyBytes = 2 * 1024 * 1024;
const maximumProtocolRuntimeSourceBytes = 64 * 1024;
/**
 * The sources with their own size limit. The root index of the protocol package
 * is a flat list of public names that `public-exports.json` locks, so it grows
 * with every operation (D-316). A test pins this list to that one path.
 */
export const sourceSizeLimitExceptions = new Map([
  ["packages/protocol/src/index.ts", 96 * 1024],
]);
const maximumStagedPolicyFiles = 200;
const maximumStagedPolicyTotalBytes = 10 * 1024 * 1024;
const maximumWorkingPolicyFiles = 10_000;
const maximumWorkingPolicyTotalBytes = 100 * 1024 * 1024;
const maximumYamlDepth = 64;
const maximumYamlNodes = 10_000;
const directivePattern = /eslint-(?:disable|enable|env)\b/gu;
const nodeBuiltinModules = new Set(
  builtinModules.flatMap((name) => [name, `node:${name}`]),
);
const rulesPattern =
  /(?:^|[{,]\s*)["']?rules["']?\s*:|\.rules\s*=|\bdelete\s+[^;\n]*\.rules\b/mu;
const bypassPattern =
  /(?:--config\b|--no-config-lookup|--quiet|--rule\b|(?:^|\s)-c(?:\s|$)|ESLINT_USE_FLAT_CONFIG|\|\|)/u;
const profileImportPattern =
  /import\s+(?:\{\s*)?([A-Za-z_$][\w$]*)(?:\s*\})?\s+from\s+["']@vllnt\/eslint-config\/[A-Za-z-]+["']/gu;
const ignoreBlockPattern = /ignores\s*:\s*\[([^\]]*)\]/gu;
const quotedValuePattern = /["']([^"']+)["']/gu;
/** Build and test output directories an ESLint config may ignore. */
const outputDirectories = String.raw`\.artifacts|\.cache|\.expo|\.next|\.next-dev|\.test-dist|build|dist|node_modules|out|playwright-report|test-results`;
/**
 * The tool entry files an ESLint config may ignore, so the lint coverage
 * check lists them: ESLint's and Vitest's own configs and generated framework
 * type stubs.
 */
const unlintedEntryFiles = String.raw`(?:eslint|vitest)\.config\.mjs|vitest\.runner\.mjs|(?:expo|next)-env\.d\.ts`;
const allowedIgnorePattern = new RegExp(
  String.raw`^(?:(?:\*\*\/)?(?:${outputDirectories})\/\*\*|${unlintedEntryFiles})$`,
  "u",
);
const outputDirectoryPattern = new RegExp(
  String.raw`(?:^|\/)(?:${outputDirectories})\/`,
  "u",
);
const unlintedEntryPattern = new RegExp(
  String.raw`(?:^|\/)(?:${unlintedEntryFiles})$`,
  "u",
);
const coverageBaselinePath = "scripts/quality/lint-coverage-baseline.json";

/**
 * @typedef {Readonly<{
 *   content: string;
 *   path: string;
 * }>} PolicyEntry
 */

/**
 * @typedef {Readonly<{
 *   dependencies?: Readonly<Record<string, string>>;
 *   devDependencies?: Readonly<Record<string, string>>;
 *   optionalDependencies?: Readonly<Record<string, string>>;
 *   peerDependencies?: Readonly<Record<string, string>>;
 *   scripts?: Readonly<Record<string, string>>;
 * }>} PackageManifest
 */

/** @param {string} path @param {string} message */
const finding = (path, message) => `${path}: ${message}`;

/** @param {string} path @returns {number} */
const maximumSourceBytes = (path) =>
  sourceSizeLimitExceptions.get(path) ?? maximumProtocolRuntimeSourceBytes;

/** @param {string} name */
const isZodModuleName = (name) => name === "zod" || name.startsWith("zod/");

/** @param {ts.Node} node */
const isZodModuleSpecifier = (node) =>
  ts.isStringLiteralLike(node) && isZodModuleName(node.text);

/** @param {ts.Node} node */
const isZodImportEquals = (node) =>
  ts.isImportEqualsDeclaration(node) &&
  ts.isExternalModuleReference(node.moduleReference) &&
  node.moduleReference.expression !== undefined &&
  isZodModuleSpecifier(node.moduleReference.expression);

/** @param {ts.Node} node */
const isDynamicModuleCall = (node) =>
  ts.isCallExpression(node) &&
  (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
    (ts.isIdentifier(node.expression) && node.expression.text === "require"));

/** @param {ts.Node} node */
const isZodExport = (node) =>
  ts.isExportDeclaration(node) &&
  node.moduleSpecifier !== undefined &&
  isZodModuleSpecifier(node.moduleSpecifier);

/** @param {ts.CallExpression} node @param {ts.SourceFile} source */
const isZodDynamicCall = (node, source) =>
  isDynamicModuleCall(node) &&
  (node.arguments[0]?.getText(source).includes("zod") ?? false);

/** @param {ts.Node} node @returns {string | undefined} */
const staticModuleName = (node) => {
  if (
    (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
    node.moduleSpecifier !== undefined &&
    ts.isStringLiteralLike(node.moduleSpecifier)
  ) {
    return node.moduleSpecifier.text;
  }
  if (
    ts.isImportEqualsDeclaration(node) &&
    ts.isExternalModuleReference(node.moduleReference) &&
    node.moduleReference.expression !== undefined &&
    ts.isStringLiteralLike(node.moduleReference.expression)
  ) {
    return node.moduleReference.expression.text;
  }
  if (ts.isCallExpression(node) && isDynamicModuleCall(node)) {
    const argument = node.arguments[0];
    if (argument !== undefined && ts.isStringLiteralLike(argument)) {
      return argument.text;
    }
  }
};

/**
 * @typedef {{
 *   dynamicModuleCall: boolean;
 *   moduleNames: Set<string>;
 *   source: ts.SourceFile;
 *   zodReference: boolean;
 * }} ModuleInspection
 */

/** @param {ts.Node} node @param {ModuleInspection} inspection */
const inspectModuleNode = (node, inspection) => {
  inspection.dynamicModuleCall ||= isDynamicModuleCall(node);
  inspection.zodReference ||=
    (ts.isImportDeclaration(node) &&
      isZodModuleSpecifier(node.moduleSpecifier)) ||
    isZodImportEquals(node) ||
    isZodExport(node) ||
    (ts.isCallExpression(node) && isZodDynamicCall(node, inspection.source));
  const moduleName = staticModuleName(node);
  if (moduleName !== undefined) inspection.moduleNames.add(moduleName);
  ts.forEachChild(node, (child) => {
    inspectModuleNode(child, inspection);
  });
};

/** @param {string} content @param {string} path */
const inspectModuleSource = (content, path) => {
  const source = ts.createSourceFile(
    path,
    content,
    ts.ScriptTarget.Latest,
    false,
    ts.ScriptKind.TS,
  );
  const inspection = {
    dynamicModuleCall: false,
    moduleNames: /** @type {Set<string>} */ (new Set()),
    source,
    zodReference: false,
  };
  inspectModuleNode(source, inspection);
  return {
    dynamicModuleCall: inspection.dynamicModuleCall,
    moduleNames: [...inspection.moduleNames].sort(),
    zodReference: inspection.zodReference,
  };
};

/** @param {string} name */
const isForbiddenClientRendererModule = (name) =>
  nodeBuiltinModules.has(name) ||
  name === "@maiaos/local-ipc" ||
  name.startsWith("@maiaos/local-ipc/") ||
  name === "@maiaos/node" ||
  name.startsWith("@maiaos/node/") ||
  name === "@maiaos/sdk" ||
  name.startsWith("@maiaos/sdk/") ||
  name.startsWith("@tauri-apps/") ||
  name.includes("/services/node");

/**
 * The Desktop edge owns the SDK transport and the Tauri bridge
 * (apps/client/README.md, "Dependency admission").
 * @param {string} name @param {string} path
 */
const isDesktopEdgeModule = (name, path) =>
  clientDesktopEdgeSourcePattern.test(path) &&
  (name === "@maiaos/sdk" ||
    name.startsWith("@maiaos/sdk/") ||
    name.startsWith("@tauri-apps/"));

/** @param {string} name @param {string} path */
const inspectClientModule = (name, path) => [
  ...(isForbiddenClientRendererModule(name) && !isDesktopEdgeModule(name, path)
    ? [
        finding(
          path,
          `client renderer must use client-core/platform ports instead of ${name}`,
        ),
      ]
    : []),
  ...(clientSharedUiSourcePattern.test(path) &&
  (name === "expo" || name.startsWith("expo-"))
    ? [finding(path, `shared UI must not import Expo platform module ${name}`)]
    : []),
];

/** @param {PolicyEntry} entry @returns {ReadonlyArray<string>} */
const inspectClientArchitecture = ({ content, path }) => {
  if (
    !clientRendererSourcePattern.test(path) ||
    /\.(?:spec|test)\.(?:[cm]?[jt]sx?)$/u.test(path)
  ) {
    return [];
  }
  try {
    const { moduleNames } = inspectModuleSource(content, path);
    return moduleNames.flatMap((name) => inspectClientModule(name, path));
  } catch {
    return [finding(path, "client renderer source could not be parsed safely")];
  }
};

/** @param {PolicyEntry} entry @returns {ReadonlyArray<string>} */
const inspectWorkspaceSourceDependencies = ({ content, path }) => {
  if (!workspaceSourcePattern.test(path)) return [];
  const limit = maximumSourceBytes(path);
  if (Buffer.byteLength(content) > limit) {
    return [
      finding(
        path,
        `workspace source exceeds the ${String(limit / 1024)} KiB policy limit`,
      ),
    ];
  }
  try {
    return inspectModuleSource(content, path).zodReference &&
      !zodAdapterSourcePattern.test(path)
      ? [finding(path, "Zod imports are forbidden; use Effect Schema")]
      : [];
  } catch {
    return [finding(path, "workspace source could not be parsed safely")];
  }
};

/** @param {PolicyEntry} entry @returns {ReadonlyArray<string>} */
const inspectProtocolRuntimeSource = ({ content, path }) => {
  if (!protocolRuntimeSourcePattern.test(path)) return [];
  const limit = maximumSourceBytes(path);
  if (Buffer.byteLength(content) > limit) {
    return [
      finding(
        path,
        `protocol runtime source exceeds the ${String(limit / 1024)} KiB limit`,
      ),
    ];
  }
  try {
    return inspectModuleSource(content, path).dynamicModuleCall
      ? [
          finding(
            path,
            "protocol runtime modules require a static schema graph",
          ),
        ]
      : [];
  } catch {
    return [
      finding(path, "protocol runtime source could not be parsed safely"),
    ];
  }
};

/** @param {string} content */
const countInlineComments = (content) =>
  [...content.matchAll(directivePattern)].length;

/**
 * A finding for a source with inline ESLint comments, unless the coverage
 * baseline's legacy count for the file covers them.
 * @param {PolicyEntry} entry
 * @param {ReadonlyMap<string, number>} inlineComments legacy counts
 * @returns {ReadonlyArray<string>}
 */
const inspectInlineDirectives = ({ content, path }, inlineComments) => {
  const count = sourcePattern.test(path) ? countInlineComments(content) : 0;
  const allowed = inlineComments.get(path);
  if (count === 0 || (allowed !== undefined && count <= allowed)) return [];
  return [
    finding(
      path,
      allowed === undefined
        ? "inline ESLint configuration comments are forbidden"
        : `${String(count)} inline ESLint comments, more than the ${String(allowed)} ${coverageBaselinePath} records; remove the new one`,
    ),
  ];
};

/**
 * @param {PolicyEntry} entry @param {ReadonlyMap<string, number>} inlineComments
 * @returns {ReadonlyArray<string>}
 */
const inspectSource = ({ content, path }, inlineComments) => [
  ...inspectInlineDirectives({ content, path }, inlineComments),
  ...(genericSourceRootPattern.test(path)
    ? [
        finding(
          path,
          "source-root dumping grounds are forbidden; use the semantic owner",
        ),
      ]
    : []),
  ...inspectWorkspaceSourceDependencies({ content, path }),
  ...inspectProtocolRuntimeSource({ content, path }),
  ...inspectClientArchitecture({ content, path }),
  ...inspectTestGit({ content, path }),
];

/** @param {string} content */
const usesSharedProfile = (content) => {
  const compact = content.replaceAll(/\s/gu, "");
  const names = [...content.matchAll(profileImportPattern)]
    .map((match) => match[1])
    .filter((name) => typeof name === "string");
  return names.some(
    (name) =>
      compact.includes(`...${name}`) ||
      compact.includes(`exportdefault${name}`),
  );
};

/** @param {string} content @returns {Array<string>} */
const ignoreValues = (content) =>
  [...content.matchAll(ignoreBlockPattern)]
    .flatMap((block) => [...(block[1] ?? "").matchAll(quotedValuePattern)])
    .map((match) => match[1])
    .filter((value) => typeof value === "string");

/** @param {string} content */
const unsupportedIgnores = (content) =>
  ignoreValues(content).filter((value) => !allowedIgnorePattern.test(value));

/**
 * The repository's own ESLint configs, which every ESLint config composes:
 * source organization (D-061), the R0b Effect-boundary and test-quality
 * rules, and the parser setting that keeps a lint run to one program.
 */
const architectureConfigs = [
  {
    module: "scripts/eslint/source-organization/index.mjs",
    name: "sourceOrganization",
  },
  {
    module: "scripts/eslint/effect-boundaries/index.mjs",
    name: "effectBoundaries",
  },
  { module: "scripts/eslint/test-quality/index.mjs", name: "testQuality" },
  {
    module: "scripts/eslint/project-service/index.mjs",
    name: "projectServiceOnly",
  },
];

/** @param {ts.Statement} statement @param {string} expected @param {string} exported */
const architectureImport = (statement, expected, exported) => {
  if (
    !ts.isImportDeclaration(statement) ||
    !ts.isStringLiteral(statement.moduleSpecifier) ||
    statement.moduleSpecifier.text !== expected
  )
    return;
  const bindings = statement.importClause?.namedBindings;
  if (
    statement.importClause?.phaseModifier !== undefined ||
    !bindings ||
    !ts.isNamedImports(bindings)
  )
    return;
  return bindings.elements.find(
    (element) =>
      !element.isTypeOnly &&
      (element.propertyName?.text ?? element.name.text) === exported,
  )?.name.text;
};

/** @param {PolicyEntry} entry @param {Readonly<{ module: string; name: string }>} config */
const composesArchitectureConfig = ({ content, path }, { module, name }) => {
  const relative = posix.relative(
    posix.dirname(path.replaceAll("\\", "/")),
    module,
  );
  const expected = relative.startsWith(".") ? relative : `./${relative}`;
  const source = ts.createSourceFile(
    path,
    content,
    ts.ScriptTarget.Latest,
    false,
    ts.ScriptKind.JS,
  );
  const names = new Set(
    source.statements
      .map((statement) => architectureImport(statement, expected, name))
      .filter((local) => local !== undefined),
  );
  return source.statements.some(
    (statement) =>
      ts.isExportAssignment(statement) &&
      !statement.isExportEquals &&
      ts.isArrayLiteralExpression(statement.expression) &&
      statement.expression.elements.some(
        (element) => ts.isIdentifier(element) && names.has(element.text),
      ),
  );
};

/** @param {PolicyEntry} entry @returns {ReadonlyArray<string>} */
const inspectConfig = ({ content, path }) => {
  if (!configPattern.test(path)) return [];
  const invalidIgnores = unsupportedIgnores(content);
  return [
    ...architectureConfigs
      .filter(
        (config) => !composesArchitectureConfig({ content, path }, config),
      )
      .map(({ name }) =>
        finding(path, `must import and compose the canonical ${name} config`),
      ),
    ...(usesSharedProfile(content)
      ? []
      : [finding(path, "must compose an @vllnt/eslint-config profile")]),
    ...(rulesPattern.test(content)
      ? [finding(path, "local rule overrides are forbidden")]
      : []),
    ...(invalidIgnores.length > 0
      ? [
          finding(
            path,
            `forbidden ignore pattern: ${invalidIgnores.join(", ")}`,
          ),
        ]
      : []),
  ];
};

/**
 * A project that turns off a type check the shared TypeScript preset turns on.
 * The baseline names the projects that predate a flag and never grows
 * (DX-STRICT), so a new project keeps every flag.
 * @param {PolicyEntry} entry @returns {ReadonlyArray<string>}
 */
const inspectProjectTypeChecks = ({ content, path }) =>
  projectConfigPattern.test(path)
    ? Array.from(content.matchAll(disabledTypeCheckPattern), ([, flag]) =>
        finding(
          path,
          `turns off ${String(flag)}, which the shared TypeScript preset turns on`,
        ),
      )
    : [];

/** @param {unknown} value @returns {value is Readonly<Record<string, string>>} */
const isStringRecord = (value) => {
  if (typeof value !== "object" || !value) return false;
  return Object.values(value).every((item) => typeof item === "string");
};

/** @param {unknown} value @returns {value is PackageManifest} */
const isPackageManifest = (value) => {
  if (typeof value !== "object" || !value) return false;
  const manifest = /** @type {Record<string, unknown>} */ (value);
  return (
    (manifest.dependencies === undefined ||
      isStringRecord(manifest.dependencies)) &&
    (manifest.scripts === undefined || isStringRecord(manifest.scripts)) &&
    (manifest.devDependencies === undefined ||
      isStringRecord(manifest.devDependencies)) &&
    (manifest.optionalDependencies === undefined ||
      isStringRecord(manifest.optionalDependencies)) &&
    (manifest.peerDependencies === undefined ||
      isStringRecord(manifest.peerDependencies))
  );
};

/** @param {PolicyEntry} entry @returns {unknown} */
const parseJson = ({ content, path }) => {
  try {
    return /** @type {unknown} */ (JSON.parse(content));
  } catch {
    throw new Error(finding(path, "is not valid JSON"));
  }
};

/** @param {PolicyEntry} entry @returns {PackageManifest} */
const parseManifest = (entry) => {
  const parsed = parseJson(entry);
  if (!isPackageManifest(parsed)) {
    throw new Error(finding(entry.path, "has an invalid scripts declaration"));
  }
  return parsed;
};

/** @param {string} path @param {string | undefined} script */
const inspectLintScript = (path, script) => {
  if (typeof script !== "string") {
    return [finding(path, "must define a lint script")];
  }
  return [
    ...(script.includes("eslint")
      ? []
      : [finding(path, "lint must execute ESLint")]),
    ...(script.includes("--max-warnings 0")
      ? []
      : [finding(path, "lint must enforce --max-warnings 0")]),
    ...(bypassPattern.test(script)
      ? [finding(path, "lint contains a forbidden bypass")]
      : []),
    ...unreadableLintWords(script).map((word) =>
      finding(
        path,
        `lint holds ${word}, which lint:policy cannot read exactly; write each step as eslint with plain path targets, joined by " && ", and put exclusions in eslint.config ignores, which lint:policy checks`,
      ),
    ),
  ];
};

/** @param {string} path @param {PackageManifest} manifest */
const inspectZodDependency = (path, manifest) => {
  const adapter =
    path === zodAdapterManifest.path &&
    manifest.dependencies?.zod === zodAdapterManifest.version;
  const { zod: _adapterZod, ...dependencies } = manifest.dependencies ?? {};
  const sections = [
    adapter ? dependencies : manifest.dependencies,
    manifest.devDependencies,
    manifest.optionalDependencies,
    manifest.peerDependencies,
  ];
  return sections.some(
    (dependencies) =>
      dependencies !== undefined &&
      Object.entries(dependencies).some(
        ([name, reference]) =>
          name === "zod" || zodPackageAliasPattern.test(reference),
      ),
  )
    ? [finding(path, "must not declare Zod; use Effect Schema")]
    : [];
};

/** The dependency sections whose packages link bins. @param {PackageManifest} manifest */
const installedDependencySections = (manifest) => [
  manifest.dependencies,
  manifest.devDependencies,
  manifest.optionalDependencies,
];

/** @param {PackageManifest} manifest */
const declaresTypeScriptOutsideCatalog = (manifest) =>
  installedDependencySections(manifest).some((dependencies) =>
    typeScriptPackageNames.some(
      (name) =>
        dependencies?.[name] !== undefined && dependencies[name] !== "catalog:",
    ),
  );

/** @param {PackageManifest} manifest */
const runsTscWithoutCompiler = (manifest) =>
  Object.values(manifest.scripts ?? {}).some((script) =>
    tscCommandPattern.test(script),
  ) &&
  !installedDependencySections(manifest).some(
    (dependencies) => dependencies?.["@typescript/native"] === "catalog:",
  );

/**
 * Keeps one `tsc` in every package (D-063): the catalog's TypeScript 7 alias
 * links it, and the catalog's `typescript` links `tsc6` instead.
 * @param {string} path @param {PackageManifest} manifest
 */
const inspectTypeScriptDependencies = (path, manifest) => [
  ...(runsTscWithoutCompiler(manifest)
    ? [
        finding(
          path,
          "runs tsc, so it must declare @typescript/native through the catalog",
        ),
      ]
    : []),
  ...(declaresTypeScriptOutsideCatalog(manifest)
    ? [
        finding(
          path,
          "must declare typescript and @typescript/native only through the catalog",
        ),
      ]
    : []),
];

/** @param {PolicyEntry} entry @returns {ReadonlyArray<string>} */
const inspectManifest = (entry) => {
  if (entry.path !== "package.json" && !manifestPattern.test(entry.path)) {
    return [];
  }
  const manifest = parseManifest(entry);
  const lintFindings = inspectLintScript(entry.path, manifest.scripts?.lint);
  const dependencyFindings = [
    ...inspectZodDependency(entry.path, manifest),
    ...inspectTypeScriptDependencies(entry.path, manifest),
  ];
  if (entry.path !== "package.json") {
    return [...lintFindings, ...dependencyFindings];
  }
  return [
    ...lintFindings,
    ...dependencyFindings,
    ...(manifest.devDependencies?.["@vllnt/eslint-config"] === "catalog:"
      ? []
      : [
          finding(
            entry.path,
            "must pin @vllnt/eslint-config through the catalog",
          ),
        ]),
  ];
};

/** @param {string} path @param {string} action */
const inspectActionReference = (path, action) =>
  action.startsWith("./") ||
  (action.startsWith("docker://")
    ? immutableContainerActionPattern.test(action)
    : immutableActionPattern.test(action))
    ? []
    : [
        finding(
          path,
          `external action ${action} must use a full 40-character lowercase commit SHA or immutable lowercase sha256 container digest`,
        ),
      ];

/** @param {string} content */
const parseActionDocuments = (content) =>
  parseAllDocuments(content, {
    logLevel: "silent",
    merge: false,
    prettyErrors: false,
    schema: "core",
    strict: true,
    stringKeys: true,
    uniqueKeys: true,
    version: "1.2",
  });

/** @param {string} path @param {import("yaml").Pair} pair */
const inspectActionPair = (path, pair) => {
  if (!isScalar(pair.key) || pair.key.value !== "uses") return [];
  if (!isScalar(pair.value) || typeof pair.value.value !== "string") {
    return [finding(path, "uses must be a scalar string")];
  }
  return inspectActionReference(path, pair.value.value);
};

/** @param {unknown} node @param {string} key */
const mappingPair = (node, key) =>
  isMap(node)
    ? node.items.find((pair) => isScalar(pair.key) && pair.key.value === key)
    : undefined;

/** @param {unknown} node @param {string} key */
const mappingValue = (node, key) => mappingPair(node, key)?.value;

/** @param {unknown} node @returns {boolean} */
const catalogMapContainsZod = (node) =>
  isMap(node) &&
  node.items.some(({ key, value }) => {
    const name =
      isScalar(key) && typeof key.value === "string" ? key.value : "";
    const reference =
      isScalar(value) && typeof value.value === "string" ? value.value : "";
    return name === "zod" || zodPackageAliasPattern.test(reference);
  });

/** @param {unknown} node @returns {boolean} */
const containsZodCatalogEntry = (node) => {
  if (catalogMapContainsZod(mappingValue(node, "catalog"))) return true;
  const catalogs = mappingValue(node, "catalogs");
  return (
    isMap(catalogs) &&
    catalogs.items.some(({ value }) => catalogMapContainsZod(value))
  );
};

/** @param {unknown} node @returns {boolean} */
const containsZodAliasScalar = (node) => {
  if (!isMap(node) && !isSeq(node) && !isScalar(node) && !isAlias(node)) {
    return false;
  }
  let found = false;
  visit(node, (_key, value) => {
    if (
      isScalar(value) &&
      typeof value.value === "string" &&
      zodPackageAliasPattern.test(value.value)
    ) {
      found = true;
      return visit.BREAK;
    }
  });
  return found;
};

const packageExtensionDependencySections = [
  "dependencies",
  "devDependencies",
  "optionalDependencies",
  "peerDependencies",
];

/** @param {unknown} node @returns {boolean} */
const containsZodPackageExtension = (node) => {
  const extensions = mappingValue(node, "packageExtensions");
  return (
    isMap(extensions) &&
    extensions.items.some(({ value }) =>
      packageExtensionDependencySections.some((section) =>
        catalogMapContainsZod(mappingValue(value, section)),
      ),
    )
  );
};

/** @param {unknown} node @returns {boolean} */
const containsWorkspaceZodAuthority = (node) =>
  containsZodCatalogEntry(node) ||
  containsZodAliasScalar(node) ||
  containsZodPackageExtension(node);

/** @param {string} path @param {unknown} node */
const inspectUsesMapping = (path, node) => {
  const pair = mappingPair(node, "uses");
  return pair ? inspectActionPair(path, pair) : [];
};

/** @param {string} path @param {unknown} node */
const inspectStepSequence = (path, node) =>
  isSeq(node)
    ? node.items.flatMap((item) => inspectUsesMapping(path, item))
    : [];

/** @param {string} path @param {unknown} node @param {string} context */
const inspectWorkflowImage = (path, node, context) => {
  if (!isScalar(node) || typeof node.value !== "string") {
    return node === undefined
      ? []
      : [finding(path, `${context} image must be a scalar string`)];
  }
  return immutableContainerImagePattern.test(node.value)
    ? []
    : [
        finding(
          path,
          `${context} image ${node.value} must use an immutable lowercase sha256 digest`,
        ),
      ];
};

/** @param {string} path @param {unknown} node */
const inspectJobContainer = (path, node) =>
  inspectWorkflowImage(
    path,
    isMap(node) ? mappingValue(node, "image") : node,
    "job container",
  );

/** @param {string} path @param {unknown} node */
const inspectJobServices = (path, node) =>
  isMap(node)
    ? node.items.flatMap(({ value }) =>
        inspectWorkflowImage(
          path,
          mappingValue(value, "image"),
          "service container",
        ),
      )
    : [];

/** @param {string} path @param {unknown} runs */
const inspectDockerActionImage = (path, runs) => {
  const using = mappingValue(runs, "using");
  if (!isScalar(using) || using.value !== "docker") return [];
  const image = mappingValue(runs, "image");
  if (!isScalar(image) || typeof image.value !== "string") {
    return [finding(path, "Docker action image must be a scalar string")];
  }
  const pinned = image.value.startsWith("docker://")
    ? immutableContainerActionPattern.test(image.value)
    : localDockerfilePattern.test(image.value) ||
      immutableContainerImagePattern.test(image.value);
  return pinned
    ? []
    : [
        finding(
          path,
          `Docker action image ${image.value} must use a local Dockerfile path or immutable lowercase sha256 digest`,
        ),
      ];
};

/** @param {string} path @param {unknown} root */
const inspectWorkflowReferences = (path, root) => {
  const jobs = mappingValue(root, "jobs");
  return isMap(jobs)
    ? jobs.items.flatMap(({ value }) => [
        ...inspectUsesMapping(path, value),
        ...inspectStepSequence(path, mappingValue(value, "steps")),
        ...inspectJobContainer(path, mappingValue(value, "container")),
        ...inspectJobServices(path, mappingValue(value, "services")),
      ])
    : [];
};

/** @param {string} path @param {unknown} root */
const inspectCompositeActionReferences = (path, root) => [
  ...inspectStepSequence(
    path,
    mappingValue(mappingValue(root, "runs"), "steps"),
  ),
  ...inspectDockerActionImage(path, mappingValue(root, "runs")),
];

/**
 * @param {string} path
 * @param {Array<string>} findings
 * @param {{ visited: number }} traversal
 * @returns {import("yaml").visitorFn<unknown>}
 */
const makePolicyYamlVisitor =
  (path, findings, traversal) => (_key, node, ancestors) => {
    traversal.visited += 1;
    if (traversal.visited > maximumYamlNodes) {
      findings.push(
        finding(path, "YAML policy input exceeds the 10000-node limit"),
      );
      return visit.BREAK;
    }
    if (ancestors.length > maximumYamlDepth) {
      findings.push(
        finding(path, "YAML policy input exceeds the 64-level limit"),
      );
      return visit.BREAK;
    }
    if (isAlias(node)) {
      findings.push(
        finding(path, "YAML aliases are forbidden in policy inputs"),
      );
      return visit.SKIP;
    }
  };

/**
 * @param {string} path
 * @param {import("yaml").Document.Parsed} document
 * @param {(path: string, root: unknown) => ReadonlyArray<string>} inspectReferences
 */
const inspectActionDocument = (path, document, inspectReferences) => {
  const parseIssue = document.errors[0] ?? document.warnings[0];
  if (parseIssue) {
    return [finding(path, `invalid YAML: ${parseIssue.message}`)];
  }
  /** @type {Array<string>} */
  const findings = [];
  visit(document, makePolicyYamlVisitor(path, findings, { visited: 0 }));
  return findings.length > 0
    ? findings
    : inspectReferences(path, document.contents);
};

/** @param {unknown} root @param {string} name */
const catalogReference = (root, name) => {
  const value = mappingValue(mappingValue(root, "catalog"), name);
  return isScalar(value) ? String(value.value) : undefined;
};

/** @param {string} path @param {unknown} root */
const inspectTypeScriptCatalog = (path, root) => {
  const api = catalogReference(root, "typescript");
  const compiler = catalogReference(root, "@typescript/native");
  return [
    ...(api === undefined || api.startsWith(typeScriptApiAliasPrefix)
      ? []
      : [
          finding(
            path,
            "catalog typescript must alias @typescript/typescript6, whose only bin is tsc6",
          ),
        ]),
    ...(compiler === undefined ||
    compiler.startsWith(typeScriptCompilerAliasPrefix)
      ? []
      : [finding(path, "catalog @typescript/native must alias typescript@7")]),
  ];
};

/** @param {string} path @param {unknown} root */
const inspectCatalogReferences = (path, root) => [
  ...(containsWorkspaceZodAuthority(root)
    ? [
        finding(
          path,
          "must not add Zod dependency authority; use Effect Schema",
        ),
      ]
    : []),
  ...inspectTypeScriptCatalog(path, root),
];

/** @param {PolicyEntry} entry @returns {ReadonlyArray<string>} */
const inspectWorkspaceCatalog = ({ content, path }) => {
  if (path !== "pnpm-workspace.yaml") return [];
  const documents = parseActionDocuments(content);
  if (documents.length !== 1) {
    return [
      finding(path, "dependency catalog must be valid single-document YAML"),
    ];
  }
  const [document] = documents;
  return document
    ? inspectActionDocument(path, document, inspectCatalogReferences)
    : [finding(path, "dependency catalog must contain one YAML document")];
};

/** @param {PolicyEntry} entry @returns {ReadonlyArray<string>} */
const inspectActionPolicy = ({ content, path }) => {
  if (!workflowPattern.test(path) && !actionManifestPattern.test(path)) {
    return [];
  }
  const documents = parseActionDocuments(content);
  if (documents.length !== 1) {
    return [finding(path, "must contain exactly one YAML document")];
  }
  const [document] = documents;
  if (!document) return [finding(path, "must contain one YAML document")];
  return inspectActionDocument(
    path,
    document,
    workflowPattern.test(path)
      ? inspectWorkflowReferences
      : inspectCompositeActionReferences,
  );
};

/** The word list and this policy's test hold French words themselves. */
const englishPolicyOwnFiles = new Set([
  "pnpm-lock.yaml",
  "scripts/quality/french-words.mjs",
  "scripts/quality/lint-policy.test.mjs",
]);

/** @param {string} path */
const isEnglishTextPath = (path) =>
  !englishPolicyOwnFiles.has(path) &&
  (sourcePattern.test(path) || englishTextPattern.test(path));

/** Source, docs and data stay in English (AGENTS.md). @param {PolicyEntry} entry */
const inspectEnglishOnly = ({ content, path }) => {
  if (!isEnglishTextPath(path)) return [];
  const french = findFrenchWords(content);
  return french.length === 0
    ? []
    : [finding(path, `English only; French words: ${french.join(", ")}`)];
};

/**
 * @param {ReadonlyArray<PolicyEntry>} entries
 * @param {ReadonlyMap<string, number>} [inlineComments] legacy inline comment counts
 * @returns {ReadonlyArray<string>}
 */
export const inspectLintPolicy = (entries, inlineComments = new Map()) =>
  entries.flatMap((entry) => [
    ...inspectSource(entry, inlineComments),
    ...inspectEnglishOnly(entry),
    ...inspectConfig(entry),
    ...inspectProjectTypeChecks(entry),
    ...inspectManifest(entry),
    ...inspectWorkspaceCatalog(entry),
    ...inspectActionPolicy(entry),
  ]);

/** @param {string} path */
const isPolicyPath = (path) =>
  isEnglishTextPath(path) ||
  sourcePattern.test(path) ||
  configPattern.test(path) ||
  workflowPattern.test(path) ||
  actionManifestPattern.test(path) ||
  path === "pnpm-workspace.yaml" ||
  path === "package.json" ||
  manifestPattern.test(path);

/** @param {string} path */
const maximumBytesForPolicyPath = (path) => {
  if (protocolRuntimeSourcePattern.test(path)) {
    return maximumSourceBytes(path);
  }
  if (
    workflowPattern.test(path) ||
    actionManifestPattern.test(path) ||
    path === "pnpm-workspace.yaml"
  ) {
    return maximumActionPolicyBytes;
  }
  return maximumPolicyBytes;
};

/** @param {string} root */
const workingPolicyPaths = (root) => {
  const output = runChecked({
    arguments: ["ls-files", "--cached", "--others", "--exclude-standard", "-z"],
    command: "git",
    cwd: root,
  });
  return output
    .split("\0")
    .filter(
      (path) =>
        path.length > 0 &&
        isPolicyPath(path) &&
        existsSync(resolve(root, path)),
    );
};

/** @param {string} root @param {ReadonlyArray<string>} paths */
const measureWorkingPolicyFiles = (root, paths) => {
  if (paths.length > maximumWorkingPolicyFiles) {
    throw new Error(
      `Too many relevant policy files (${String(paths.length)}).`,
    );
  }
  const files = paths.map((path) => {
    const metadata = lstatSync(resolve(root, path));
    if (!metadata.isFile()) {
      throw new Error(`Policy path is not a regular file: ${path}.`);
    }
    if (metadata.size > maximumBytesForPolicyPath(path)) {
      throw new Error(`Policy file is too large: ${path}.`);
    }
    return { path, size: metadata.size };
  });
  const totalBytes = files.reduce((total, { size }) => total + size, 0);
  if (totalBytes > maximumWorkingPolicyTotalBytes) {
    throw new Error("Working policy content exceeds the 100 MiB safety limit.");
  }
  return files;
};

/** @param {string} root @returns {ReadonlyArray<PolicyEntry>} */
const readWorkingEntries = (root) =>
  measureWorkingPolicyFiles(root, workingPolicyPaths(root)).map(({ path }) => ({
    content: readFileSync(resolve(root, path), "utf8"),
    path,
  }));

/**
 * @param {Readonly<{ inlineComments?: ReadonlyMap<string, number>; root?: string; staged?: boolean }>} [options]
 */
export const checkLintPolicy = ({
  inlineComments = new Map(),
  root = repositoryRoot,
  staged = false,
} = {}) =>
  staged
    ? inspectLintPolicy(
        readStagedFiles(root, {
          include: isPolicyPath,
          maximumBytes: maximumPolicyBytes,
          maximumBytesForPath: maximumBytesForPolicyPath,
          maximumFiles: maximumStagedPolicyFiles,
          maximumTotalBytes: maximumStagedPolicyTotalBytes,
        }),
        inlineComments,
      )
    : [
        ...inspectLintPolicy(readWorkingEntries(root), inlineComments),
        ...checkExtensionFiles(root),
      ];

/**
 * @typedef {Readonly<{ manifest: string; prefix: string; runs: ReadonlyArray<import("../hooks/lint-coverage.mjs").EslintRun> }>} LintedPackage
 */

/**
 * Whether a lint run of the package that owns the path reaches it: named by
 * an ESLint target, outside that command's ignore patterns and build output.
 * @param {string} path @param {ReadonlyArray<LintedPackage>} packages
 */
const lintOwner = (path, packages) => {
  const owner = packages
    .filter(({ prefix }) => path.startsWith(prefix))
    .toSorted((left, right) => right.prefix.length - left.prefix.length)[0];
  const local = owner ? path.slice(owner.prefix.length) : path;
  const linted =
    owner !== undefined &&
    !outputDirectoryPattern.test(local) &&
    lintRunsCover(owner.runs, local);
  return {
    linted,
    manifest: owner?.manifest ?? "package.json",
    readable: owner?.runs.every(({ unreadable }) => unreadable.length === 0),
  };
};

/**
 * Each package's directory prefix and ESLint commands.
 * @param {ReadonlyArray<PolicyEntry>} manifests @returns {Array<LintedPackage>}
 */
const lintPackages = (manifests) =>
  manifests.map((entry) => {
    const directory = posix.dirname(entry.path);
    return {
      manifest: entry.path,
      prefix: directory === "." ? "" : `${directory}/`,
      runs: eslintRuns(parseManifest(entry).scripts?.lint ?? ""),
    };
  });

/**
 * One finding per package whose lint script the allow-list cannot read; no
 * file under it counts as linted.
 * @param {ReadonlyArray<LintedPackage>} packages
 */
const unreadableManifests = (packages) =>
  packages
    .filter(({ runs }) => runs.some((run) => run.unreadable.length > 0))
    .map(({ manifest }) =>
      finding(
        manifest,
        'lint:policy cannot read its lint script exactly, so no file under it counts as linted; write each step as eslint with plain path targets, joined by " && ", and put exclusions in eslint.config ignores',
      ),
    );

/**
 * The exceptions to lint coverage, which never grow: each legacy file's
 * inline ESLint comment count and the tool entry files no lint run reaches.
 * The baseline growth check (docs/contributing/development.mdx#baselines-never-grow)
 * fails a new entry or a higher count.
 * @typedef {Readonly<{ inlineComments: ReadonlyMap<string, number>; unlintedEntryFiles: ReadonlySet<string> }>} CoverageBaseline
 */

const eslintConfigPattern = /(?:^|\/)eslint\.config\.[cm]?[jt]s$/u;
const outputIgnorePattern = new RegExp(
  String.raw`^(?:\*\*\/)?(?:${outputDirectories})\/\*\*$`,
  "u",
);

/**
 * Whether an ESLint config in the path's directory or above may ignore it:
 * an ignore whose last part names the file or is a glob other than a build
 * output folder, or an `ignores` lint:policy cannot read, which fails closed.
 * @param {string} path @param {ReadonlyArray<PolicyEntry>} configs
 */
const configMayIgnore = (path, configs) =>
  configs
    .filter((config) => {
      const directory = posix.dirname(config.path);
      return directory === "." || path.startsWith(`${directory}/`);
    })
    .some(({ content }) => {
      const readable = [...content.matchAll(ignoreBlockPattern)].length;
      const written = content.match(/\b(?:globalI|i)gnores\b/gu)?.length ?? 0;
      return (
        written > readable ||
        ignoreValues(content).some((value) => {
          const last = value.split("/").at(-1) ?? "";
          return (
            last === posix.basename(path) ||
            (/[*?[{]/u.test(value) && !outputIgnorePattern.test(value))
          );
        })
      );
    });

/**
 * The path, with its uncovered reason, that no required lint run reaches;
 * a listed tool entry file passes, and any other unlinted entry file fails.
 * @param {ReadonlyArray<string>} paths tracked paths
 * @param {ReadonlyArray<PolicyEntry>} manifests the root and workspace package.json files
 * @param {Readonly<{ configs?: ReadonlyArray<PolicyEntry>; unlintedEntryFiles?: ReadonlySet<string> }>} [options]
 *   the tracked ESLint configs and the listed tool entry files
 * @returns {Array<string>}
 */
export const inspectLintCoverage = (
  paths,
  manifests,
  { configs = [], unlintedEntryFiles = new Set() } = {},
) => {
  const packages = lintPackages(manifests);
  const files = paths
    .filter((path) => sourcePattern.test(path) && !unlintedEntryFiles.has(path))
    .flatMap((path) => {
      const { linted, manifest, readable } = lintOwner(path, packages);
      if (readable === false) return [];
      const entry = unlintedEntryPattern.test(path);
      return linted && !(entry && configMayIgnore(path, configs))
        ? []
        : [finding(path, uncoveredReason(manifest, entry))];
    });
  return [...unreadableManifests(packages), ...files];
};

/** @param {string} manifest @param {boolean} entry a tool entry file */
const uncoveredReason = (manifest, entry) =>
  entry
    ? `a tool entry file that no lint run reaches, or that an ESLint config in its scope may ignore; lint it through the lint script in ${manifest} and a tsconfig.json there, and ignore it in no eslint.config (the unlintedEntryFiles list in ${coverageBaselinePath} only shrinks)`
    : `no required lint run covers this file; add its directory to the lint script in ${manifest} and to a tsconfig.json there, or move it under a linted directory`;

/**
 * Coverage baseline entries that no longer hold: a listed entry file that is
 * gone or not a tool entry file, or a legacy count above the file's comments.
 * @param {CoverageBaseline} baseline
 * @param {ReadonlySet<string>} tracked
 * @param {(path: string) => string} read
 * @returns {Array<string>}
 */
export const staleCoverageEntries = (baseline, tracked, read) => [
  ...[...baseline.unlintedEntryFiles]
    .filter((path) => !tracked.has(path) || !unlintedEntryPattern.test(path))
    .map((path) =>
      finding(
        coverageBaselinePath,
        `remove "${path}" from unlintedEntryFiles: it is not a tracked tool entry file`,
      ),
    ),
  ...[...baseline.inlineComments]
    .map(([path, allowed]) => ({
      allowed,
      count: tracked.has(path) ? countInlineComments(read(path)) : 0,
      path,
    }))
    .filter(({ allowed, count }) => count < allowed)
    .map(({ count, path }) =>
      finding(
        coverageBaselinePath,
        count === 0
          ? `remove "${path}" from inlineComments: it has no inline ESLint comment left`
          : `lower "${path}" in inlineComments to ${String(count)}`,
      ),
    ),
];

/** @param {string} root @returns {CoverageBaseline} */
export const readCoverageBaseline = (root) => {
  /** @type {unknown} */
  const parsed = JSON.parse(
    readFileSync(resolve(root, coverageBaselinePath), "utf8"),
  );
  const fields =
    typeof parsed === "object" && parsed !== null
      ? /** @type {Record<string, unknown>} */ (parsed)
      : {};
  const { inlineComments, unlintedEntryFiles } = fields;
  if (
    typeof inlineComments !== "object" ||
    inlineComments === null ||
    Array.isArray(inlineComments) ||
    !Object.values(inlineComments).every(
      (count) => Number.isInteger(count) && count > 0,
    ) ||
    !Array.isArray(unlintedEntryFiles) ||
    !unlintedEntryFiles.every((path) => typeof path === "string")
  ) {
    throw new Error(
      `${coverageBaselinePath} must hold an inlineComments object of positive counts and an unlintedEntryFiles array of paths.`,
    );
  }
  return {
    inlineComments: new Map(
      /** @type {Array<[string, number]>} */ (Object.entries(inlineComments)),
    ),
    unlintedEntryFiles: new Set(unlintedEntryFiles),
  };
};

/** @param {string} root @returns {Array<string>} tracked paths that exist */
const trackedPaths = (root) =>
  runChecked({ arguments: ["ls-files", "-z"], command: "git", cwd: root })
    .split("\0")
    .filter((path) => path.length > 0 && existsSync(resolve(root, path)));

/**
 * @param {string} root @param {ReadonlyArray<string>} paths
 * @param {(path: string) => boolean} include @returns {Array<PolicyEntry>}
 */
const readEntries = (root, paths, include) =>
  paths.filter(include).map((path) => ({
    content: readFileSync(resolve(root, path), "utf8"),
    path,
  }));

/** @param {string} path */
const isManifest = (path) =>
  path === "package.json" || manifestPattern.test(path);
/** @param {string} path */
const isEslintConfig = (path) => eslintConfigPattern.test(path);

/** @param {string} root @param {CoverageBaseline} baseline */
export const checkLintCoverage = (root, baseline) => {
  const paths = trackedPaths(root);
  const findings = [
    ...inspectLintCoverage(paths, readEntries(root, paths, isManifest), {
      configs: readEntries(root, paths, isEslintConfig),
      unlintedEntryFiles: baseline.unlintedEntryFiles,
    }),
    ...staleCoverageEntries(baseline, new Set(paths), (path) =>
      readFileSync(resolve(root, path), "utf8"),
    ),
  ];
  const sources = paths.filter((path) => sourcePattern.test(path));
  const listed = sources.filter((path) =>
    baseline.unlintedEntryFiles.has(path),
  );
  return {
    findings,
    summary: [
      `lint coverage: ${String(sources.length)} tracked JavaScript and TypeScript files, ${String(listed.length)} tool entry files listed in ${coverageBaselinePath}, ${String(findings.length)} findings`,
    ],
  };
};

const baselinePath = "scripts/quality/lint-policy-baseline.json";

/**
 * Legacy findings that predate the policy (R0a). The list
 * can shrink and never grow: a new finding fails, and so does a listed finding
 * that no longer occurs, until someone deletes its line from the baseline.
 * @param {ReadonlyArray<string>} findings
 * @param {ReadonlyArray<string>} baseline
 * @param {Readonly<{ partial: boolean }>} options `partial` (staged runs) skips the stale check.
 * @returns {Array<string>}
 */
export const applyLintPolicyBaseline = (findings, baseline, { partial }) => {
  const known = new Set(baseline);
  const current = new Set(findings);
  return [
    ...findings.filter((finding) => !known.has(finding)),
    ...(partial
      ? []
      : baseline
          .filter((finding) => !current.has(finding))
          .map(
            (finding) =>
              `${baselinePath}: remove the resolved legacy finding "${finding}"`,
          )),
  ];
};

/** @param {string} root @returns {Array<string>} */
export const readLintPolicyBaseline = (root) => {
  /** @type {unknown} */
  const parsed = JSON.parse(readFileSync(resolve(root, baselinePath), "utf8"));
  if (
    typeof parsed !== "object" ||
    parsed === null ||
    !("findings" in parsed) ||
    !Array.isArray(parsed.findings) ||
    !parsed.findings.every((finding) => typeof finding === "string")
  ) {
    throw new Error(`${baselinePath} must hold a findings array of strings.`);
  }
  return parsed.findings;
};

/**
 * The rule ledgers, which never grow, checked against the whole tree: source
 * organization, Effect boundaries, test quality and the dependency graph.
 * @param {string} root
 */
export const checkRuleLedgers = (root) => {
  const paths = listSourcePaths(root);
  return [
    checkSourceOrganizationBaseline({ paths, root }),
    checkEffectBoundaries({ paths, root }),
    checkTestQuality({ paths, root }),
    checkDependencyGraph({ root }),
    checkPackageOwnership({ root }),
    checkReachableFiles({ root }),
  ];
};

/**
 * The coverage baseline's growth since the comparison base, from the
 * baseline growth check, so an added entry or a raised count fails here too,
 * as does a CI base the clone cannot compare with.
 * @param {string} root @param {NodeJS.ProcessEnv} [environment]
 */
export const coverageGrowth = (root, environment = process.env) => ({
  findings: checkComparisonBase(root, environment).findings.filter(
    (message) =>
      message.startsWith(`${coverageBaselinePath}:`) ||
      message.startsWith("Shrink-only baselines:"),
  ),
  summary: [],
});

/** @param {boolean} staged @param {CoverageBaseline} coverage */
const ledgersFor = (staged, coverage) =>
  staged
    ? []
    : [
        ...checkRuleLedgers(repositoryRoot),
        checkLintCoverage(repositoryRoot, coverage),
        coverageGrowth(repositoryRoot),
      ];

const run = () => {
  const arguments_ = process.argv.slice(2);
  if (arguments_.some((argument) => argument !== "--staged")) {
    throw new Error("Usage: lint-policy.mjs [--staged]");
  }
  const staged = arguments_.includes("--staged");
  // Staged runs leave the rule ledgers to ESLint on the staged files.
  const coverage = readCoverageBaseline(repositoryRoot);
  const ledgers = ledgersFor(staged, coverage);
  const findings = [
    ...applyLintPolicyBaseline(
      checkLintPolicy({ inlineComments: coverage.inlineComments, staged }),
      readLintPolicyBaseline(repositoryRoot),
      { partial: staged },
    ),
    ...ledgers.flatMap((ledger) => ledger.findings),
  ];
  ledgers.forEach(({ summary }) => {
    summary.forEach((line) => {
      console.info(line);
    });
  });
  findings.forEach((message) => {
    console.error(message);
  });
  if (findings.length > 0) process.exitCode = 1;
};

if (isDirectRun(import.meta.url)) {
  try {
    run();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
