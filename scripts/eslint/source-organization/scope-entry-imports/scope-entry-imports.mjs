import { posix } from "node:path";

import { policyLink, sourceOrganizationPolicy } from "../policy/index.mjs";
import {
  fileKey,
  parseFileName,
  sourceLocation,
  violation,
} from "../source-file/index.mjs";

import { moduleReferences } from "./module-references.mjs";

/**
 * @typedef {import("../source-file/source-file.mjs").FileSystem} FileSystem
 * @typedef {import("../source-file/source-file.mjs").SourceFile} SourceFile
 * @typedef {import("../source-file/violation.mjs").Report} Report
 * @typedef {import("../source-file/violation.mjs").RuleInput} RuleInput
 * @typedef {import("../source-file/violation.mjs").SourceRule} SourceRule
 * @typedef {import("../source-file/violation.mjs").Violation} Violation
 * @typedef {Readonly<{ directory: string; stem: string }>} ImportTarget
 * @typedef {import("./module-references.mjs").ModuleReference} ModuleReference
 */

const codeExtension = /\.(?:[cm]?[jt]sx?)$/u;
const assetExtension =
  /\.(?:avif|css|gif|html|ico|jpe?g|json|md|mdx|mp3|mp4|otf|png|scss|sql|svg|ttf|txt|wasm|wav|webp|woff2?|ya?ml)$/iu;
const moduleExtensions = [
  ".ts",
  ".tsx",
  ".mts",
  ".cts",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
];

/** @param {string} specifier */
const isDirectorySpecifier = (specifier) =>
  specifier.endsWith("/") || /(?:^|\/)\.{1,2}$/u.test(specifier);

/** @param {string} target @param {FileSystem} fileSystem */
const isExtensionlessDirectory = (target, fileSystem) =>
  !moduleExtensions.some(
    (extension) => fileSystem.stat(`${target}${extension}`) === "file",
  ) && fileSystem.stat(target) === "directory";

/** @param {string} specifier @param {string} target @param {FileSystem} fileSystem @returns {ImportTarget} */
const resolveTarget = (specifier, target, fileSystem) => {
  if (
    isDirectorySpecifier(specifier) ||
    (!codeExtension.test(specifier) &&
      isExtensionlessDirectory(target, fileSystem))
  )
    return { directory: target, stem: "index" };
  const basename = posix.basename(target);
  const file = codeExtension.test(basename) ? basename : `${basename}.ts`;
  return {
    directory: posix.dirname(target),
    stem: parseFileName(file)?.stem ?? basename,
  };
};

const { importAliases, privateEffectEntries } = sourceOrganizationPolicy;

/** The private Effect entry stem of the source's workspace, if it has one. @param {SourceFile} source */
const effectEntryStem = (source) => privateEffectEntries[source.workspace];

/** @param {SourceFile} source */
const admitsEffectEntry = (source) => effectEntryStem(source) !== undefined;

/** A public entry: index.ts, or the source root's index.ts, but not its test. @param {SourceFile} source */
const isPublicEntry = (source) =>
  source.name.stem === "index" && !source.name.test;

/** @param {SourceFile} source */
const entryMessage = (source) =>
  admitsEffectEntry(source) ? "entryOrEffectEntry" : "entry";

/** A testing/ folder belongs to the scope that contains it. @param {string} directory */
const owningScope = (directory) =>
  posix.basename(directory) === "testing"
    ? posix.dirname(directory)
    : directory;

/** @param {string} scope @param {string} ancestor */
const isWithin = (scope, ancestor) =>
  scope === ancestor || scope.startsWith(`${ancestor}/`);

/** @param {SourceFile} source @param {ImportTarget} target @returns {string | undefined} */
const classify = (source, target) => {
  const importer = owningScope(source.directory);
  const owner = owningScope(target.directory);
  if (posix.basename(target.directory) !== "testing") {
    if (admitsEffectEntry(source) && target.stem === effectEntryStem(source))
      return isPublicEntry(source) ? "effectEntry" : undefined;
    return owner === importer || target.stem === "index"
      ? undefined
      : entryMessage(source);
  }
  const testCode =
    source.name.test || posix.basename(source.directory) === "testing";
  if (!testCode) return "testSupport";
  return isWithin(importer, owner) ? undefined : "fixture";
};

/** @param {string} text @param {number} position */
const positionOf = (text, position) => {
  const before = text.slice(0, position);
  return {
    column: position - (before.lastIndexOf("\n") + 1),
    line: before.split("\n").length,
  };
};

/** @param {string} specifier */
const entryFor = (specifier) => {
  const folder = posix.dirname(specifier);
  return codeExtension.test(specifier) ? `${folder}/index.js` : folder;
};

/** @param {string} specifier @param {string} stem */
const effectEntryFor = (specifier, stem) =>
  `${posix.dirname(specifier)}/${stem}.js`;

/** Relative specifiers and the policy's workspace aliases resolve to a path. @param {SourceFile} source @param {string} specifier */
const targetOf = (source, specifier) => {
  if (specifier.startsWith("."))
    return posix.normalize(posix.join(source.directory, specifier));
  const aliases = importAliases[source.workspace] ?? {};
  const alias = Object.keys(aliases).find((prefix) =>
    specifier.startsWith(prefix),
  );
  return alias === undefined
    ? undefined
    : posix.normalize(
        posix.join(
          source.sourceRoot,
          aliases[alias] ?? ".",
          specifier.slice(alias.length),
        ),
      );
};

/** @param {string} path @param {string} target @param {FileSystem} fileSystem */
const isAsset = (path, target, fileSystem) =>
  assetExtension.test(path) ||
  (!codeExtension.test(path) && fileSystem.stat(target) === "file");

/** @param {RuleInput} input @param {ModuleReference} reference @returns {ReadonlyArray<Report>} */
const inspectReference = ({ fileSystem, source, text }, reference) => {
  const specifier = reference.specifier.replace(/[?#].*$/u, "");
  const target = targetOf(source, specifier);
  if (
    target === undefined ||
    sourceLocation(target)?.workspace !== source.workspace ||
    isAsset(specifier, target, fileSystem)
  )
    return [];
  const messageId = classify(
    source,
    resolveTarget(specifier, target, fileSystem),
  );
  if (messageId === undefined) return [];
  return [
    {
      data: {
        effectEntry: effectEntryFor(specifier, effectEntryStem(source) ?? ""),
        entry: entryFor(specifier),
        specifier,
      },
      loc: {
        end: positionOf(text, reference.end),
        start: positionOf(text, reference.start),
      },
      messageId,
    },
  ];
};

/** @param {RuleInput} input @returns {ReadonlyArray<Violation>} */
const check = (input) =>
  violation(
    fileKey(input.source),
    moduleReferences(input.text, input.source.filename).flatMap((reference) =>
      inspectReference(input, reference),
    ),
  );

/** @type {SourceRule} */
export const scopeEntryImports = {
  check,
  description:
    "An import that leaves its scope, relative or through a workspace alias, targets the other scope's index, not a private file; protocol and SDK scopes also share Effect values through one private entry (effect-schema.ts, effect.ts), which public entries never import.",
  messages: {
    effectEntry: `A public entry must not import the private Effect entry {{specifier}}; export only transport-neutral contracts from index.ts so that public declarations never reach effect (${policyLink("effectEntries")}).`,
    entry: `Import {{specifier}} through its scope entry {{entry}} and export what you need from that index.ts; private files stay inside their scope (${policyLink("imports")}).`,
    entryOrEffectEntry: `Import {{specifier}} through its scope entry {{entry}}, or an Effect value through the scope's private entry {{effectEntry}}, and export what you need from there; private files stay inside their scope (${policyLink("effectEntries")}).`,
    fixture: `Fixture {{specifier}} belongs to another scope; move it to the testing/ folder of the nearest scope both share (${policyLink("tests")}).`,
    testSupport: `Production code must not import test support {{specifier}}; move the shared code into a production scope (${policyLink("tests")}).`,
  },
  name: "scope-entry-imports",
};
