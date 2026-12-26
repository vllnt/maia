import { Buffer } from "node:buffer";
import console from "node:console";
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  opendirSync,
  openSync,
  readSync,
} from "node:fs";
import { resolve } from "node:path";
import process from "node:process";
import { TextDecoder } from "node:util";

import { isDirectRun, repositoryRoot } from "../dev/environment.mjs";

import { checks } from "./arch/architecture-manifest.mjs";
import {
  checkGuidePairs,
  checkInstructionBudgets,
  repositoryBudgets,
} from "./ci-guards/instruction-budget.mjs";
import { checkPlanningMaterial } from "./ci-guards/planning-material.mjs";
import {
  checkArchitecturePageDrift,
  checkDocumentationDrift,
} from "./documentation/documentation-drift.mjs";

const componentContainers = ["apps", "packages", "services"];
const importantFolders = [
  ".github",
  ".githooks",
  "apps",
  "extensions",
  "packages",
  "scripts",
  "services",
];
const repositoryEntryPoints = ["README.md"];
const componentIndexPath = "AGENTS.md";
const maximumAreaReadmeBytes = 2 * 1024 * 1024;
const maximumComponentIndexBytes = 256 * 1024;
const maximumImmediateEntries = 256;
const maximumManifestBytes = 64 * 1024;
const maximumReadOperations = 32;
const maximumReadmeBytes = 256 * 1024;
// O_NOFOLLOW is not uniform across platforms; descriptor and post-read identity
// checks remain the portable authority even when this optimization is absent.
const noFollowFlag =
  typeof constants.O_NOFOLLOW === "number" ? constants.O_NOFOLLOW : 0;
const safeComponentNamePattern = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u;
const componentReadmeRoutePattern =
  /\]\(\s*<?(\.\/(?:apps|packages|services)\/[A-Za-z0-9][A-Za-z0-9._-]{0,127}\/README\.md)>?(?:\s+(?:"[^"\r\n]*"|'[^'\r\n]*'))?\s*\)/gu;
const markdownCommentPattern = /<!--[\s\S]*?(?:-->|$)/gu;
const markdownFencePattern =
  /^ {0,3}(?:`{3,}|~{3,})[^\r\n]*\r?\n[\s\S]*?^ {0,3}(?:`{3,}|~{3,})[ \t]*$/gmu;
const utf8Decoder = new TextDecoder("utf-8", { fatal: true });

/**
 * @typedef {Readonly<
 *   | { metadata: import("node:fs").BigIntStats; status: "available" }
 *   | { status: "missing" }
 *   | { status: "unavailable" }
 * >} MetadataInspection
 */

/** @typedef {Readonly<{ bytesRead: number; ended: boolean }>} DescriptorRead */

/**
 * @typedef {Readonly<{
 *   content: string | false;
 *   findings: ReadonlyArray<string>;
 *   missing: boolean;
 * }>} TextFileInspection
 */

/**
 * @typedef {Readonly<{
 *   kind: string;
 *   maximumBytes: number;
 *   missingFinding: string | false;
 *   path: string;
 *   root: string;
 * }>} TextFileOptions
 */

/**
 * @typedef {Readonly<
 *   | { findings: ReadonlyArray<string>; metadata: import("node:fs").BigIntStats }
 *   | { findings: ReadonlyArray<string>; metadata: false }
 * >} DirectoryInspection
 */

/**
 * @typedef {Readonly<
 *   | { entries: ReadonlyArray<import("node:fs").Dirent>; reason: false }
 *   | { entries: false; reason: "bounded" | "changed" | "unavailable" }
 * >} DirectoryRead
 */

/**
 * @typedef {Readonly<{
 *   component: string | false;
 *   findings: ReadonlyArray<string>;
 * }>} ComponentInspection
 */

/**
 * @typedef {Readonly<{
 *   complete: boolean;
 *   components: ReadonlyArray<string>;
 *   findings: ReadonlyArray<string>;
 * }>} ComponentContainerInspection
 */

/** @param {string} root @param {string} path */
const absolutePath = (root, path) => resolve(root, ...path.split("/"));

/** @param {unknown} error @param {string} code */
const hasErrorCode = (error, code) =>
  error instanceof Error && "code" in error && error.code === code;

/** @param {string} path @returns {MetadataInspection} */
const inspectMetadata = (path) => {
  try {
    return { metadata: lstatSync(path, { bigint: true }), status: "available" };
  } catch (error) {
    return hasErrorCode(error, "ENOENT")
      ? { status: "missing" }
      : { status: "unavailable" };
  }
};

/** @param {import("node:fs").BigIntStats} left @param {import("node:fs").BigIntStats} right */
const hasSameIdentity = (left, right) =>
  left.dev === right.dev && left.ino === right.ino;

/** @param {import("node:fs").BigIntStats} left @param {import("node:fs").BigIntStats} right */
const hasSameSnapshot = (left, right) =>
  hasSameIdentity(left, right) &&
  left.size === right.size &&
  left.ctimeNs === right.ctimeNs &&
  left.mtimeNs === right.mtimeNs;

/** @param {number} descriptor */
const inspectDescriptor = (descriptor) => {
  try {
    return fstatSync(descriptor, { bigint: true });
  } catch {
    return false;
  }
};

/** @param {string} path */
const openRegularFile = (path) => {
  try {
    return openSync(path, constants.O_RDONLY | noFollowFlag);
  } catch {
    return false;
  }
};

/** @param {number} descriptor */
const closeRegularFile = (descriptor) => {
  try {
    closeSync(descriptor);
    return true;
  } catch {
    return false;
  }
};

/**
 * @param {number} descriptor
 * @param {Buffer} buffer
 * @param {Readonly<{ offset: number; operations: number }>} [state]
 * @returns {DescriptorRead | false}
 */
const readDescriptor = (descriptor, buffer, state) => {
  const { offset, operations } = state ?? { offset: 0, operations: 0 };
  if (offset === buffer.length) return { bytesRead: offset, ended: false };
  if (operations === maximumReadOperations) return false;
  const count = readSync(
    descriptor,
    buffer,
    offset,
    buffer.length - offset,
    offset,
  );
  return count === 0
    ? { bytesRead: offset, ended: true }
    : readDescriptor(descriptor, buffer, {
        offset: offset + count,
        operations: operations + 1,
      });
};

/** @param {number} descriptor @param {import("node:fs").BigIntStats} pathMetadata @param {number} maximumBytes */
const readOpenedBytes = (descriptor, pathMetadata, maximumBytes) => {
  try {
    const before = inspectDescriptor(descriptor);
    if (
      before === false ||
      !before.isFile() ||
      !hasSameIdentity(pathMetadata, before) ||
      before.size > BigInt(maximumBytes)
    ) {
      return false;
    }
    const buffer = Buffer.alloc(maximumBytes + 1);
    const read = readDescriptor(descriptor, buffer);
    const after = inspectDescriptor(descriptor);
    if (
      read === false ||
      after === false ||
      !read.ended ||
      read.bytesRead !== Number(before.size) ||
      !hasSameSnapshot(before, after)
    ) {
      return false;
    }
    return buffer.subarray(0, read.bytesRead);
  } catch {
    return false;
  }
};

/** @param {string} path @param {import("node:fs").BigIntStats} metadata @param {number} maximumBytes */
const readStableBytes = (path, metadata, maximumBytes) => {
  const descriptor = openRegularFile(path);
  if (descriptor === false) return false;
  const content = readOpenedBytes(descriptor, metadata, maximumBytes);
  const closed = closeRegularFile(descriptor);
  const after = inspectMetadata(path);
  return closed &&
    content !== false &&
    after.status === "available" &&
    hasSameSnapshot(metadata, after.metadata)
    ? content
    : false;
};

/** @param {string | false} finding @param {boolean} missing @returns {TextFileInspection} */
const textFileFailure = (finding, missing) => ({
  content: false,
  findings: finding === false ? [] : [finding],
  missing,
});

/** @param {TextFileOptions} options @param {import("node:fs").BigIntStats} metadata */
const inspectAvailableFileMetadata = (
  { kind, maximumBytes, path },
  metadata,
) => {
  if (!metadata.isFile() || metadata.isSymbolicLink())
    return `${path}: ${kind} must be a regular file and must not be a symbolic link`;
  return metadata.size > BigInt(maximumBytes)
    ? `${path}: ${kind} exceeds the ${String(maximumBytes)} byte inspection limit`
    : false;
};

/** @param {TextFileOptions} options @param {import("node:fs").BigIntStats} metadata @returns {TextFileInspection} */
const readAvailableTextFile = (options, metadata) => {
  const { kind, maximumBytes, path, root } = options;
  const bytes = readStableBytes(
    absolutePath(root, path),
    metadata,
    maximumBytes,
  );
  if (bytes === false) {
    return textFileFailure(
      `${path}: ${kind} changed or became unavailable during inspection`,
      false,
    );
  }
  try {
    return { content: utf8Decoder.decode(bytes), findings: [], missing: false };
  } catch {
    return textFileFailure(
      `${path}: ${kind} must contain valid UTF-8 text`,
      false,
    );
  }
};

/** @param {TextFileOptions} options @returns {TextFileInspection} */
const inspectTextFile = (options) => {
  const { kind, missingFinding, path, root } = options;
  const inspected = inspectMetadata(absolutePath(root, path));
  if (inspected.status === "missing")
    return textFileFailure(missingFinding, true);
  if (inspected.status === "unavailable")
    return textFileFailure(
      `${path}: ${kind} could not be inspected safely`,
      false,
    );
  const finding = inspectAvailableFileMetadata(options, inspected.metadata);
  return finding === false
    ? readAvailableTextFile(options, inspected.metadata)
    : textFileFailure(finding, false);
};

/** @param {string} root @param {string} path @param {string} kind @returns {DirectoryInspection} */
const inspectDirectory = (root, path, kind) => {
  const inspected = inspectMetadata(absolutePath(root, path));
  if (inspected.status !== "available") {
    return {
      findings: [
        `${path}: ${kind} must be a real directory and must not be a symbolic link`,
      ],
      metadata: false,
    };
  }
  const { metadata } = inspected;
  return metadata.isDirectory() && !metadata.isSymbolicLink()
    ? { findings: [], metadata }
    : {
        findings: [
          `${path}: ${kind} must be a real directory and must not be a symbolic link`,
        ],
        metadata: false,
      };
};

/** @param {string} content @param {string} path @param {string} kind */
const inspectNonemptyMarkdown = (content, path, kind) =>
  content.trim().length === 0
    ? [`${path}: ${kind} must contain non-empty UTF-8 Markdown`]
    : [];

/** @param {string} root @param {string} path */
const inspectRepositoryEntryPoint = (root, path) => {
  const file = inspectTextFile({
    kind: "repository entry-point document",
    maximumBytes: maximumReadmeBytes,
    missingFinding: `${path}: required repository entry-point document is missing; add a regular UTF-8 text file`,
    path,
    root,
  });
  return typeof file.content === "string"
    ? [
        ...file.findings,
        ...inspectNonemptyMarkdown(
          file.content,
          path,
          "repository entry-point document",
        ),
      ]
    : file.findings;
};

/** @param {string} root @param {string} folder */
const inspectImportantFolder = (root, folder) => {
  const directory = inspectDirectory(root, folder, "important folder");
  if (directory.metadata === false) return directory.findings;
  const readme = `${folder}/README.md`;
  const file = inspectTextFile({
    kind: "navigation README",
    maximumBytes: componentContainers.includes(folder)
      ? maximumAreaReadmeBytes
      : maximumReadmeBytes,
    missingFinding: `${readme}: required navigation README is missing; document purpose, ownership, child shape, navigation, verification, and canonical links`,
    path: readme,
    root,
  });
  return typeof file.content === "string"
    ? [
        ...file.findings,
        ...inspectNonemptyMarkdown(file.content, readme, "navigation README"),
      ]
    : file.findings;
};

/** @param {string} root */
const inspectRepositoryEntryPoints = (root) =>
  repositoryEntryPoints.flatMap((path) =>
    inspectRepositoryEntryPoint(root, path),
  );

/** @param {string} root */
const inspectImportantFolders = (root) =>
  importantFolders.flatMap((folder) => inspectImportantFolder(root, folder));

/** @param {import("node:fs").Dirent} left @param {import("node:fs").Dirent} right */
const compareDirectoryEntries = (left, right) => {
  if (left.name < right.name) return -1;
  if (left.name > right.name) return 1;
  return 0;
};

/** @param {import("node:fs").Dir} directory @param {ReadonlyArray<import("node:fs").Dirent>} entries @returns {ReadonlyArray<import("node:fs").Dirent> | false} */
const readNextDirectoryEntry = (directory, entries) => {
  const entry = directory.readSync();
  if (!entry) return [...entries].sort(compareDirectoryEntries);
  if (entries.length === maximumImmediateEntries) return false;
  return readNextDirectoryEntry(directory, [...entries, entry]);
};

/** @param {string} root @param {string} container @returns {import("node:fs").Dir | false} */
const openComponentDirectory = (root, container) => {
  try {
    return opendirSync(absolutePath(root, container));
  } catch {
    return false;
  }
};

/** @param {import("node:fs").Dir} directory @returns {DirectoryRead} */
const readComponentDirectory = (directory) => {
  try {
    const entries = readNextDirectoryEntry(directory, []);
    return entries === false
      ? { entries, reason: "bounded" }
      : { entries, reason: false };
  } catch {
    return { entries: false, reason: "unavailable" };
  }
};

/** @param {import("node:fs").Dir} directory */
const closeComponentDirectory = (directory) => {
  try {
    directory.closeSync();
    return true;
  } catch {
    return false;
  }
};

/** @param {string} root @param {string} container @param {import("node:fs").BigIntStats} before @returns {DirectoryRead} */
const readImmediateEntries = (root, container, before) => {
  const directory = openComponentDirectory(root, container);
  if (directory === false) return { entries: false, reason: "unavailable" };
  const read = readComponentDirectory(directory);
  const closed = closeComponentDirectory(directory);
  const after = inspectMetadata(absolutePath(root, container));
  if (
    !closed ||
    after.status !== "available" ||
    !hasSameSnapshot(before, after.metadata)
  ) {
    return { entries: false, reason: "changed" };
  }
  return read;
};

/** @param {string} content @param {string} manifest */
const inspectManifestContent = (content, manifest) => {
  let parsed;
  try {
    parsed = /** @type {unknown} */ (JSON.parse(content));
  } catch {
    return [`${manifest}: component manifest must be a valid JSON object`];
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed))
    return [`${manifest}: component manifest must be a valid JSON object`];
  const { name } = /** @type {Record<string, unknown>} */ (parsed);
  return typeof name === "string" && name.trim().length > 0
    ? []
    : [`${manifest}: component manifest must declare a non-empty string name`];
};

/** @param {string} root @param {string} component */
const inspectComponentManifest = (root, component) => {
  const manifest = `${component}/package.json`;
  const file = inspectTextFile({
    kind: "component manifest",
    maximumBytes: maximumManifestBytes,
    missingFinding: false,
    path: manifest,
    root,
  });
  return {
    findings:
      typeof file.content === "string"
        ? [...file.findings, ...inspectManifestContent(file.content, manifest)]
        : file.findings,
    registered: !file.missing,
  };
};

/** @param {string} root @param {string} component */
const inspectComponentReadme = (root, component) => {
  const readme = `${component}/README.md`;
  const file = inspectTextFile({
    kind: "component README",
    maximumBytes: maximumReadmeBytes,
    missingFinding: `${readme}: required component README is missing; add a regular file beside ${component}/package.json`,
    path: readme,
    root,
  });
  return typeof file.content === "string"
    ? [
        ...file.findings,
        ...inspectNonemptyMarkdown(file.content, readme, "component README"),
      ]
    : file.findings;
};

/** @param {string} root @param {string} container @param {string} name */
const inspectUnsafeComponentName = (root, container, name) => {
  const manifest = inspectMetadata(
    absolutePath(root, `${container}/${name}/package.json`),
  );
  return manifest.status === "missing"
    ? []
    : [
        `${container}: registered immediate component has an unsupported directory name; use 1-128 ASCII letters, digits, dot, underscore, or hyphen`,
      ];
};

/** @param {string} root @param {string} component @param {import("node:fs").BigIntStats} before */
const inspectComponentDirectoryStability = (root, component, before) => {
  const after = inspectMetadata(absolutePath(root, component));
  return after.status === "available" && hasSameSnapshot(before, after.metadata)
    ? []
    : [`${component}: component directory changed during inspection`];
};

/** @param {string} root @param {string} container @param {string} name @returns {DirectoryInspection} */
const inspectImmediateChildDirectory = (root, container, name) => {
  const inspected = inspectMetadata(absolutePath(root, `${container}/${name}`));
  if (inspected.status === "unavailable") {
    return {
      findings: [`${container}: immediate child could not be inspected safely`],
      metadata: false,
    };
  }
  if (
    inspected.status === "missing" ||
    !inspected.metadata.isDirectory() ||
    inspected.metadata.isSymbolicLink()
  ) {
    return { findings: [], metadata: false };
  }
  return { findings: [], metadata: inspected.metadata };
};

/** @param {string} root @param {string} container @param {string} name @returns {ComponentInspection} */
const inspectComponentEntry = (root, container, name) => {
  const directory = inspectImmediateChildDirectory(root, container, name);
  if (directory.metadata === false)
    return { component: false, findings: directory.findings };
  if (!safeComponentNamePattern.test(name)) {
    return {
      component: false,
      findings: inspectUnsafeComponentName(root, container, name),
    };
  }
  const component = `${container}/${name}`;
  const manifest = inspectComponentManifest(root, component);
  if (!manifest.registered)
    return { component: false, findings: manifest.findings };
  const readmeFindings = inspectComponentReadme(root, component);
  return {
    component,
    findings: [
      ...manifest.findings,
      ...readmeFindings,
      ...inspectComponentDirectoryStability(
        root,
        component,
        directory.metadata,
      ),
    ],
  };
};

/** @param {string} container @param {"bounded" | "changed" | "unavailable" | false} reason */
const componentScanFinding = (container, reason) =>
  reason === "bounded"
    ? `${container}: immediate component scan exceeds ${String(maximumImmediateEntries)} entries; remove generated children or split the workspace before rerunning the gate`
    : `${container}: immediate component directory changed or became unavailable during inspection`;

/** @param {string} root @param {string} container @returns {ComponentContainerInspection} */
const inspectComponentContainer = (root, container) => {
  const directory = inspectDirectory(root, container, "important folder");
  if (directory.metadata === false)
    return { complete: false, components: [], findings: [] };
  const read = readImmediateEntries(root, container, directory.metadata);
  if (read.entries === false) {
    return {
      complete: false,
      components: [],
      findings: [componentScanFinding(container, read.reason)],
    };
  }
  const inspections = read.entries.map((entry) =>
    inspectComponentEntry(root, container, entry.name),
  );
  const after = inspectMetadata(absolutePath(root, container));
  const complete =
    after.status === "available" &&
    hasSameSnapshot(directory.metadata, after.metadata);
  return {
    complete,
    components: inspections.flatMap(({ component }) =>
      component === false ? [] : [component],
    ),
    findings: [
      ...inspections.flatMap(({ findings }) => findings),
      ...(complete ? [] : [componentScanFinding(container, "changed")]),
    ],
  };
};

/** @param {string} root */
const readComponentIndex = (root) => {
  const file = inspectTextFile({
    kind: "component index",
    maximumBytes: maximumComponentIndexBytes,
    missingFinding: `${componentIndexPath}: required component index is missing`,
    path: componentIndexPath,
    root,
  });
  if (typeof file.content !== "string")
    return { content: false, findings: file.findings };
  const findings = inspectNonemptyMarkdown(
    file.content,
    componentIndexPath,
    "component index",
  );
  return findings.length === 0
    ? { content: file.content, findings: file.findings }
    : { content: false, findings: [...file.findings, ...findings] };
};

/** @param {string} content */
const extractComponentRoutes = (content) =>
  [
    ...content
      .replaceAll(markdownCommentPattern, "")
      .replaceAll(markdownFencePattern, "")
      .matchAll(componentReadmeRoutePattern),
  ].flatMap((match) => (match[1] === undefined ? [] : [match[1]]));

/** @param {ReadonlyArray<string>} routes */
const countComponentRoutes = (routes) =>
  routes.reduce((counts, route) => {
    counts.set(route, (counts.get(route) ?? 0) + 1);
    return counts;
  }, /** @type {Map<string, number>} */ (new Map()));

/** @param {string} route */
const componentForRoute = (route) =>
  route.slice("./".length, -"/README.md".length);

/** @param {ReadonlyArray<string>} components @param {string} content */
const inspectComponentRoutes = (components, content) => {
  const componentSet = new Set(components);
  const routeCounts = countComponentRoutes(extractComponentRoutes(content));
  const missing = components.flatMap((component) => {
    const route = `./${component}/README.md`;
    return routeCounts.has(route)
      ? []
      : [
          `${componentIndexPath}: missing current README route for ${component}; add a Markdown link to ${route}`,
        ];
  });
  const indexed = [...routeCounts].flatMap(([route, count]) => {
    const component = componentForRoute(route);
    return [
      ...(count === 1
        ? []
        : [
            `${componentIndexPath}: duplicate README route for ${component} appears ${String(count)} times; keep exactly one link`,
          ]),
      ...(componentSet.has(component)
        ? []
        : [
            `${componentIndexPath}: stale README route for ${component} has no immediate package manifest; remove the link or register the component`,
          ]),
    ];
  });
  return [...missing, ...indexed];
};

/**
 * @param {Readonly<{ root?: string }>} [options]
 * @returns {ReadonlyArray<string>}
 */
export const checkDocumentationPolicy = ({ root = repositoryRoot } = {}) => {
  const entryPointFindings = inspectRepositoryEntryPoints(root);
  const importantFindings = inspectImportantFolders(root);
  const componentInspections = componentContainers.map((container) =>
    inspectComponentContainer(root, container),
  );
  const components = componentInspections.flatMap(
    ({ components: discovered }) => discovered,
  );
  const componentFindings = componentInspections.flatMap(
    ({ findings }) => findings,
  );
  const componentDiscoveryComplete = componentInspections.every(
    ({ complete }) => complete,
  );
  const index = readComponentIndex(root);
  const routeFindings =
    componentDiscoveryComplete && typeof index.content === "string"
      ? inspectComponentRoutes(components, index.content)
      : [];
  return [
    ...entryPointFindings,
    ...importantFindings,
    ...componentFindings,
    ...index.findings,
    ...routeFindings,
  ].sort();
};

const run = () => {
  if (process.argv.length > 2) {
    console.error("Usage: documentation-policy.mjs");
    process.exitCode = 1;
    return;
  }
  const findings = [
    ...checkDocumentationPolicy(),
    ...checkDocumentationDrift(),
    ...checkArchitecturePageDrift({ checks }),
    ...checkInstructionBudgets(repositoryBudgets()),
    ...checkGuidePairs(repositoryRoot),
    ...checkPlanningMaterial(),
  ];
  findings.forEach((message) => {
    console.error(message);
  });
  if (findings.length > 0) process.exitCode = 1;
};

if (isDirectRun(import.meta.url)) {
  try {
    run();
  } catch {
    console.error(
      "documentation policy failed safely; retry in a stable, readable checkout",
    );
    process.exitCode = 1;
  }
}
