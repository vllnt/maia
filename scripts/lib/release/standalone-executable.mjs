import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, parse, relative, resolve, sep } from "node:path";
import { brotliCompressSync, constants as zlibConstants } from "node:zlib";

import * as Predicate from "effect/Predicate";
import { build } from "esbuild";

import { publishedChannelOf } from "../../release/publish/version.mjs";

import {
  collectNativeArtifacts,
  makeNativeNoticeLines,
  makeNativeSbomComponent,
  writeReleaseManifest,
} from "./native-release-artifacts.mjs";
import { componentNoticeFiles, readNoticeBodies } from "./notice-files.mjs";
import { buildDefines } from "./release-build.mjs";
import { formatPayloadSizes } from "./standalone-payload.mjs";

const bomReferenceField = "bom-ref";
const maximumBundleComponents = 1024;
const maximumManifestBytes = 1024 * 1024;
const maximumNoticesBytes = 8 * 1024 * 1024;
const defineIdentifierPattern = /^[A-Z][A-Z0-9_]*$/u;
const exactNodeVersionPattern = /^\d+\.\d+\.\d+$/u;

/**
 * @typedef {{
 *   readonly artifactName: string,
 *   readonly bundledInputs?: ReadonlyArray<string>,
 *   readonly displayName: string,
 *   readonly embeddedNodeVersionIdentifier?: string,
 *   readonly embeddedVersionIdentifier: string,
 *   readonly compressPayload?: boolean,
 *   readonly commonJsRequireCompatibility?: boolean,
 *   readonly entryPoint: string,
 *   readonly launcher?: string,
 *   readonly external?: ReadonlyArray<string>,
 *   readonly generatorPath: string,
 *   readonly embeddedDefineValues?: Readonly<Record<string, string | number | undefined>>,
 *   readonly legacyArtifacts?: ReadonlyArray<string>,
 *   readonly missingReleaseEvidence?: ReadonlyArray<string>,
 *   readonly nativeArtifacts?: ReadonlyArray<import("./native-release-artifacts.mjs").NativeArtifactInput>,
 *   readonly packageDirectory: string,
 *   readonly packageVersionOverride?: string,
 *   readonly panelDirectory?: string,
 *   readonly releaseBuild?: boolean,
 *   readonly releaseManifestName?: string,
 *   readonly repositoryRoot: string,
 * }} StandaloneExecutableInput
 * @typedef {Readonly<{ enginesNode?: string; license?: string; name: string; version: string }>} PackageManifest
 * @typedef {Readonly<{
 *   executable: string,
 *   launcher?: string,
 *   metafile: string,
 *   notices: string,
 *   outputDirectory: string,
 *   panelDirectory?: string,
 *   payloadSizes: string,
 *   sbom: string,
 *   sourceMap: string,
 * }>} ArtifactPaths
 * @typedef {Readonly<{
 *   manifest: PackageManifest,
 *   noticeFiles: ReadonlyArray<string>,
 *   packageRoot: string,
 *   thirdParty: boolean,
 * }>} BundleComponent
 * @typedef {Readonly<{
 *   components: ReadonlyArray<BundleComponent>,
 *   input: StandaloneExecutableInput,
 *   manifest: PackageManifest,
 *   nativeArtifacts: ReadonlyArray<import("./native-release-artifacts.mjs").NativeArtifactEvidence>,
 *   paths: ArtifactPaths,
 * }>} SbomWriteInput
 */

/** @param {string} path @returns {unknown} */
const readJson = (path) => {
  if (statSync(path).size > maximumManifestBytes) {
    throw new Error(`${path} exceeds the package-manifest size bound.`);
  }
  return JSON.parse(readFileSync(path, "utf8"));
};

/** @param {unknown} value @param {string} path @returns {PackageManifest} */
const parsePackageManifest = (value, path) => {
  if (!Predicate.isObject(value)) {
    throw new TypeError(`${path} must be an object.`);
  }
  const { engines, license, name, version } = value;
  if (typeof name !== "string" || name === "") {
    throw new TypeError(`${path} must declare a package name.`);
  }
  if (typeof version !== "string" || version === "") {
    throw new TypeError(`${path} must declare a package version.`);
  }
  if (license !== undefined && typeof license !== "string") {
    throw new TypeError(`${path} has an unsupported license declaration.`);
  }
  const enginesNode =
    Predicate.isObject(engines) && typeof engines.node === "string"
      ? engines.node
      : undefined;
  return {
    ...(enginesNode === undefined ? {} : { enginesNode }),
    ...(license === undefined ? {} : { license }),
    name,
    version,
  };
};

/** @param {string} directory */
const hasPackageIdentity = (directory) => {
  const manifestPath = resolve(directory, "package.json");
  if (!existsSync(manifestPath)) return false;
  const manifest = readJson(manifestPath);
  return (
    Predicate.isObject(manifest) &&
    typeof manifest.name === "string" &&
    manifest.name !== "" &&
    typeof manifest.version === "string" &&
    manifest.version !== ""
  );
};

/** @param {string} directory @param {string} volumeRoot @returns {string} */
const findPackageRootFrom = (directory, volumeRoot) => {
  if (hasPackageIdentity(directory)) return directory;
  const parent = dirname(directory);
  return directory === volumeRoot || parent === directory
    ? ""
    : findPackageRootFrom(parent, volumeRoot);
};

/** @param {string} packageDirectory @param {string} inputPath */
const findPackageRoot = (packageDirectory, inputPath) => {
  const directory = dirname(resolve(packageDirectory, inputPath));
  return findPackageRootFrom(directory, parse(directory).root);
};

/** @param {string} name @param {string} version */
const npmPackageUrl = (name, version) => {
  const segments = name
    .split("/")
    .map((segment) => encodeURIComponent(segment));
  return `pkg:npm/${segments.join("/")}@${encodeURIComponent(version)}`;
};

/** @param {string} repositoryRoot @param {string} path */
const workspacePath = (repositoryRoot, path) =>
  relative(repositoryRoot, path).split(sep).join("/");

/**
 * With a launcher, the bundle is `<name>-main.mjs` and the launcher, a plain
 * file the build copies, takes the name `<name>.mjs`. A `panelDirectory` (the
 * local panel's build, which the caller places beside the bundle) binds each
 * of its files to the release manifest.
 * @param {StandaloneExecutableInput} input @returns {ArtifactPaths}
 */
const resolveArtifactPaths = (input) => {
  const outputDirectory = resolve(input.packageDirectory, "dist/bin");
  const bundleName =
    input.launcher === undefined
      ? input.artifactName
      : `${input.artifactName}-main`;
  return {
    executable: resolve(outputDirectory, `${bundleName}.mjs`),
    ...(input.launcher === undefined
      ? {}
      : { launcher: resolve(outputDirectory, `${input.artifactName}.mjs`) }),
    metafile: resolve(outputDirectory, `${input.artifactName}.meta.json`),
    notices: resolve(outputDirectory, `${input.artifactName}.NOTICES.txt`),
    outputDirectory,
    ...(input.panelDirectory === undefined
      ? {}
      : {
          panelDirectory: resolve(input.packageDirectory, input.panelDirectory),
        }),
    payloadSizes: resolve(
      outputDirectory,
      `${input.artifactName}.payload.meta.json`,
    ),
    sbom: resolve(outputDirectory, `${input.artifactName}.cdx.json`),
    sourceMap: resolve(outputDirectory, `${bundleName}.mjs.map`),
  };
};

/** @param {StandaloneExecutableInput} input @param {ArtifactPaths} paths */
const placeLauncher = (input, paths) => {
  if (input.launcher === undefined || paths.launcher === undefined) return;
  copyFileSync(resolve(input.packageDirectory, input.launcher), paths.launcher);
  chmodSync(paths.launcher, 0o755);
};

/** @param {StandaloneExecutableInput} input */
const embeddedDefines = (input) => {
  const values = Object.entries(input.embeddedDefineValues ?? {});
  if (values.length > 32) {
    throw new Error(`${input.displayName} exceeds the embedded-define bound.`);
  }
  return Object.fromEntries(
    values.map(([identifier, value]) => {
      if (!defineIdentifierPattern.test(identifier)) {
        throw new TypeError(
          `${input.displayName} has an invalid build define.`,
        );
      }
      return [identifier, JSON.stringify(value) ?? "undefined"];
    }),
  );
};

/**
 * @param {StandaloneExecutableInput} input
 * @param {PackageManifest} manifest
 */
const embeddedNodeVersionDefine = (input, manifest) => {
  const identifier = input.embeddedNodeVersionIdentifier;
  if (identifier === undefined) return {};
  if (!defineIdentifierPattern.test(identifier)) {
    throw new TypeError(`${input.displayName} has an invalid Node define.`);
  }
  if (
    manifest.enginesNode === undefined ||
    !exactNodeVersionPattern.test(manifest.enginesNode)
  ) {
    throw new TypeError(
      `${input.displayName} must declare the exact embedded Node version.`,
    );
  }
  return { [identifier]: JSON.stringify(manifest.enginesNode) };
};

/**
 * Replaces the bundle with a loader that inflates it, and returns the sizes
 * the size gate counts: the brotli payload and the loader, not the base64
 * text that carries the payload.
 * @param {string} path
 * @returns {import("./standalone-payload.mjs").PayloadSizes}
 */
const compressBundlePayload = (path) => {
  const source = readFileSync(path);
  const newline = source.indexOf(10);
  const payload =
    source.subarray(0, 2).toString() === "#!" && newline >= 0
      ? source.subarray(newline + 1)
      : source;
  const compressed = brotliCompressSync(payload, {
    params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 11 },
  });
  const encoded = compressed.toString("base64");
  // Imports originating in this payload inherit the executable's location.
  // Keep the hook for deferred imports; dependencies keep their own parent URLs.
  const executable = `#!/usr/bin/env node\nimport{brotliDecompressSync as d}from"node:zlib";import{Buffer as B}from"node:buffer";import{registerHooks as h}from"node:module";const u="data:text/javascript;base64,"+d(B.from("${encoded}","base64")).toString("base64");h({resolve(s,c,n){return n(s,c.parentURL===u?{...c,parentURL:import.meta.url}:c)}});await import(u);\n`;
  writeFileSync(path, executable);
  const fileBytes = Buffer.byteLength(executable);
  return {
    fileBytes,
    loaderBytes: fileBytes - encoded.length,
    payloadBytes: compressed.length,
    sha256: createHash("sha256").update(executable).digest("hex"),
  };
};

/** @param {StandaloneExecutableInput} input @param {PackageManifest} manifest */
const bundleDefines = (input, manifest) => ({
  ...embeddedNodeVersionDefine(input, manifest),
  [input.embeddedVersionIdentifier]: JSON.stringify(manifest.version),
  ...embeddedDefines(input),
  ...buildDefines(input.releaseBuild === true),
});

/** @param {StandaloneExecutableInput} input @param {ArtifactPaths} paths @param {import("esbuild").Metafile} metafile */
const finalizeBundle = (input, paths, metafile) => {
  if (input.compressPayload === true) {
    writeFileSync(
      paths.payloadSizes,
      formatPayloadSizes(compressBundlePayload(paths.executable)),
    );
  }
  writeFileSync(paths.metafile, `${JSON.stringify(metafile)}\n`);
  return metafile;
};

/**
 * @param {StandaloneExecutableInput} input
 * @param {PackageManifest} manifest
 * @param {ArtifactPaths} paths
 * @returns {Promise<import("esbuild").Metafile>}
 */
const buildBundle = async (input, manifest, paths) => {
  const result = await build({
    absWorkingDir: input.packageDirectory,
    banner:
      input.commonJsRequireCompatibility === true
        ? {
            js: 'import { createRequire as __maiaCreateRequire } from "node:module"; const require = __maiaCreateRequire(import.meta.url);',
          }
        : undefined,
    bundle: true,
    define: bundleDefines(input, manifest),
    entryPoints: [input.entryPoint],
    external: [...(input.external ?? [])],
    format: "esm",
    legalComments: "external",
    metafile: true,
    minifyIdentifiers: true,
    minifySyntax: true,
    minifyWhitespace: true,
    outfile: paths.executable,
    platform: "node",
    sourcemap: "linked",
    sourcesContent: false,
    target: "node24",
  });
  if (result.metafile === undefined) {
    throw new Error("esbuild did not return bundle metadata.");
  }
  return finalizeBundle(input, paths, result.metafile);
};

/**
 * The release version a CI build embeds in place of the workspace's, from
 * `MAIA_RELEASE_VERSION`: the build runs before the release rewrites the
 * manifests. A version Maia does not publish throws (D-202).
 * @param {Readonly<Record<string, string | undefined>>} environment
 */
export const npmPackageVersionOverrideFromEnvironment = (environment) => {
  const override = environment.MAIA_RELEASE_VERSION;
  if (override !== undefined) publishedChannelOf(override);
  return override;
};

/** @param {StandaloneExecutableInput} input @param {PackageManifest} manifest @param {boolean} workspace */
const withPackageVersionOverride = (input, manifest, workspace) => {
  const override = input.packageVersionOverride;
  if (override === undefined) return manifest;
  publishedChannelOf(override);
  return workspace && manifest.name.startsWith("@maiaos/")
    ? { ...manifest, version: override }
    : manifest;
};

/** @param {StandaloneExecutableInput} input @param {string} packageRoot */
const readComponent = (input, packageRoot) => {
  const manifestPath = resolve(packageRoot, "package.json");
  const sourceManifest = parsePackageManifest(
    readJson(manifestPath),
    manifestPath,
  );
  const thirdParty = packageRoot.includes(`${sep}node_modules${sep}`);
  const manifest = withPackageVersionOverride(
    input,
    sourceManifest,
    !thirdParty,
  );
  const noticeFiles = thirdParty
    ? componentNoticeFiles(input.repositoryRoot, packageRoot, manifest)
    : [];
  if (thirdParty && manifest.license === undefined) {
    throw new Error(`${manifest.name} does not declare a license.`);
  }
  if (thirdParty && noticeFiles.length === 0) {
    throw new Error(`${manifest.name} does not ship a license or notice file.`);
  }
  return { manifest, noticeFiles, packageRoot, thirdParty };
};

/**
 * The components of the esbuild input graph and of `bundledInputs`, the
 * absolute source paths another bundler put into the same package (the Node
 * ships the panel's build). Both go through the same notice and license
 * checks, so a bundled package without a notice fails the build the same way.
 * @param {StandaloneExecutableInput} input
 * @param {PackageManifest} packageManifest
 * @param {import("esbuild").Metafile} metafile
 * @returns {ReadonlyArray<BundleComponent>}
 */
const collectComponents = (input, packageManifest, metafile) => {
  const roots = new Set(
    [...Object.keys(metafile.inputs), ...(input.bundledInputs ?? [])]
      .map((path) => findPackageRoot(input.packageDirectory, path))
      .filter((path) => path !== ""),
  );
  if (roots.size > maximumBundleComponents) {
    throw new Error(
      `${input.displayName} bundle exceeds the component-count bound.`,
    );
  }
  return [...roots]
    .map((root) => readComponent(input, root))
    .filter(
      ({ packageRoot }) =>
        resolve(packageRoot) !== resolve(input.packageDirectory),
    )
    .toSorted((left, right) =>
      left.manifest.name === right.manifest.name
        ? left.manifest.version.localeCompare(right.manifest.version)
        : left.manifest.name.localeCompare(right.manifest.name),
    );
};

/** @param {StandaloneExecutableInput} input @param {PackageManifest} packageManifest @param {ReadonlyArray<BundleComponent>} components */
const verifyComponentSet = (input, packageManifest, components) => {
  const identities = components.map(
    ({ manifest }) => `${manifest.name}@${manifest.version}`,
  );
  const rootIdentity = `${packageManifest.name}@${packageManifest.version}`;
  if (
    identities.includes(rootIdentity) ||
    new Set(identities).size !== identities.length
  ) {
    throw new Error(
      `${input.displayName} bundle contains ambiguous component identities.`,
    );
  }
};

/** @param {ReadonlyMap<string, string>} noticeBodies @param {string} path */
const noticeBodyAt = (noticeBodies, path) => {
  const body = noticeBodies.get(path);
  if (body === undefined) {
    throw new Error(`The notice body for ${path} was not collected.`);
  }
  return body;
};

/** @param {StandaloneExecutableInput} input @param {ReadonlyArray<BundleComponent>} components @param {ReadonlyMap<string, string>} noticeBodies */
const makeNoticeSections = (input, components, noticeBodies) =>
  components.flatMap(({ manifest, noticeFiles, packageRoot }) => [
    "",
    "================================================================================",
    `${manifest.name} ${manifest.version}`,
    `Declared license: ${manifest.license ?? "UNKNOWN"}`,
    `Bundled source: ${workspacePath(input.repositoryRoot, packageRoot)}`,
    ...noticeFiles.flatMap((path) => [
      "",
      `--- ${workspacePath(input.repositoryRoot, path)} ---`,
      noticeBodyAt(noticeBodies, path),
    ]),
  ]);

/** @param {SbomWriteInput} options */
const writeNotices = (options) => {
  const thirdParty = options.components.filter(
    (component) => component.thirdParty,
  );
  const noticeFiles = thirdParty.flatMap(({ noticeFiles }) => noticeFiles);
  const noticeBodies = readNoticeBodies(noticeFiles, maximumNoticesBytes);
  writeFileSync(
    options.paths.notices,
    [
      `${options.input.displayName} third-party notices`,
      "",
      "Generated from the exact input graph of what this package bundles. Do not edit by hand.",
      ...makeNoticeSections(options.input, thirdParty, noticeBodies),
      ...makeNativeNoticeLines(
        options.nativeArtifacts,
        options.input.repositoryRoot,
      ),
      "",
    ].join("\n"),
  );
};

/** @param {StandaloneExecutableInput} input @param {BundleComponent} component */
const makeSbomComponent = (input, component) => ({
  [bomReferenceField]: `${component.manifest.name}@${component.manifest.version}`,
  ...(component.manifest.license === undefined
    ? {}
    : { licenses: [{ license: { name: component.manifest.license } }] }),
  name: component.manifest.name,
  properties: [
    {
      name: "maia:source-kind",
      value: component.thirdParty ? "third-party" : "workspace",
    },
    {
      name: "maia:source-path",
      value: workspacePath(input.repositoryRoot, component.packageRoot),
    },
  ],
  purl: npmPackageUrl(component.manifest.name, component.manifest.version),
  scope: "required",
  type: "library",
  version: component.manifest.version,
});

/** @param {ReadonlyArray<Record<string, unknown>>} components @param {string} rootReference */
const makeSbomDependencies = (components, rootReference) => [
  {
    dependsOn: components.map((component) => component[bomReferenceField]),
    ref: rootReference,
  },
  ...components.map((component) => ({
    dependsOn: [],
    ref: component[bomReferenceField],
  })),
];

/** @param {SbomWriteInput} options @param {string} digest @param {string} rootReference */
const makeSbomMetadata = (
  { input, manifest, paths },
  digest,
  rootReference,
) => ({
  component: {
    [bomReferenceField]: rootReference,
    hashes: [{ alg: "SHA-256", content: digest }],
    name: manifest.name,
    type: "application",
    version: manifest.version,
  },
  properties: [
    {
      name: "maia:artifact",
      value: `dist/bin/${basename(paths.executable)}`,
    },
    { name: "maia:generator", value: input.generatorPath },
  ],
});

/** @param {SbomWriteInput} options */
const makeSbom = ({ components, input, manifest, nativeArtifacts, paths }) => {
  const digest = createHash("sha256")
    .update(readFileSync(paths.executable))
    .digest("hex");
  const rootReference = `${manifest.name}@${manifest.version}`;
  const sbomComponents = components.map((component) =>
    makeSbomComponent(input, component),
  );
  const nativeSbomComponents = nativeArtifacts.map((artifact) =>
    makeNativeSbomComponent(artifact, manifest.version, input.repositoryRoot),
  );
  const allComponents = [...sbomComponents, ...nativeSbomComponents];
  return {
    $schema: "https://cyclonedx.org/schema/bom-1.6.schema.json",
    bomFormat: "CycloneDX",
    components: allComponents,
    dependencies: makeSbomDependencies(allComponents, rootReference),
    metadata: makeSbomMetadata(
      { components, input, manifest, nativeArtifacts, paths },
      digest,
      rootReference,
    ),
    specVersion: "1.6",
    version: 1,
  };
};

/** @param {SbomWriteInput} options */
const writeSbom = (options) => {
  writeFileSync(
    options.paths.sbom,
    `${JSON.stringify(makeSbom(options), undefined, 2)}\n`,
  );
};

/** @param {SbomWriteInput} options */
const writeOptionalReleaseManifest = (options) => {
  if (options.input.releaseManifestName === undefined) return;
  writeReleaseManifest({
    artifactName: options.input.artifactName,
    displayName: options.input.displayName,
    generatorPath: options.input.generatorPath,
    manifestName: options.input.releaseManifestName,
    missingReleaseEvidence: options.input.missingReleaseEvidence ?? [],
    nativeArtifacts: options.nativeArtifacts,
    packageName: options.manifest.name,
    paths: options.paths,
    repositoryRoot: options.input.repositoryRoot,
    version: options.manifest.version,
  });
};

/** @param {StandaloneExecutableInput} input */
export const buildStandaloneExecutable = async (input) => {
  const paths = resolveArtifactPaths(input);
  const manifestPath = resolve(input.packageDirectory, "package.json");
  const sourceManifest = parsePackageManifest(
    readJson(manifestPath),
    manifestPath,
  );
  const manifest = withPackageVersionOverride(input, sourceManifest, true);
  input.legacyArtifacts?.forEach((artifact) => {
    rmSync(resolve(paths.outputDirectory, artifact), { force: true });
  });
  const nativeArtifacts = collectNativeArtifacts({
    nativeArtifacts: input.nativeArtifacts,
    outputDirectory: paths.outputDirectory,
    repositoryRoot: input.repositoryRoot,
  });
  const metafile = await buildBundle(input, manifest, paths);
  placeLauncher(input, paths);
  const components = collectComponents(input, manifest, metafile);
  verifyComponentSet(input, manifest, components);
  const evidence = { components, input, manifest, nativeArtifacts, paths };
  writeNotices(evidence);
  writeSbom(evidence);
  writeOptionalReleaseManifest(evidence);
  if (!statSync(paths.executable).isFile()) {
    throw new Error(`${input.displayName} executable was not created.`);
  }
};
