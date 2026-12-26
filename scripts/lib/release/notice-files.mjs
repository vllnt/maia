import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";

const maximumNoticeFilesPerComponent = 16;
const maximumNoticeFileBytes = 1024 * 1024;

/** @param {string} packageRoot @returns {ReadonlyArray<string>} */
export const findNoticeFiles = (packageRoot) => {
  const noticeFiles = readdirSync(packageRoot, { withFileTypes: true })
    .filter(
      (entry) =>
        entry.isFile() &&
        /^(?:licen[cs]e|notice)(?:[.-].*)?$/iu.test(entry.name),
    )
    .map((entry) => resolve(packageRoot, entry.name))
    .toSorted((left, right) => left.localeCompare(right));
  if (noticeFiles.length > maximumNoticeFilesPerComponent) {
    throw new Error(`${packageRoot} ships too many root notice files.`);
  }
  const oversizedNotice = noticeFiles.find(
    (noticeFile) => statSync(noticeFile).size > maximumNoticeFileBytes,
  );
  if (oversizedNotice !== undefined) {
    throw new Error(`${oversizedNotice} exceeds the notice-file size bound.`);
  }
  return noticeFiles;
};

/** @param {string} path @param {string} digest */
const verifyRetainedNotice = (path, digest) => {
  if (
    statSync(path).size > maximumNoticeFileBytes ||
    createHash("sha256").update(readFileSync(path)).digest("hex") !== digest
  ) {
    throw new Error(`${path} retained notice hash mismatch.`);
  }
  return path;
};

/**
 * This reviewed release may use retained upstream notices.
 * @param {string} repositoryRoot
 * @param {string} packageRoot
 * @param {{ name: string; version: string; license?: string }} manifest
 * @returns {ReadonlyArray<string>}
 */
export const componentNoticeFiles = (repositoryRoot, packageRoot, manifest) => [
  ...packageNoticeFiles(repositoryRoot, packageRoot, manifest),
  ...embeddedNoticeFiles(packageRoot, manifest),
];

/**
 * @param {string} repositoryRoot
 * @param {string} packageRoot
 * @param {{ name: string; version: string; license?: string }} manifest
 * @returns {ReadonlyArray<string>}
 */
const packageNoticeFiles = (repositoryRoot, packageRoot, manifest) => {
  const installed = findNoticeFiles(packageRoot);
  if (installed.length > 0) return installed;
  // The exact published README contains the full MIT grant and copyright.
  // npm gitHead: 85cd8c854aefbf1bb636789d80364cfac8ea1583.
  // Reverified registry.npmjs.org/data-uri-to-buffer/4.0.1 and tarball bytes.
  if (
    manifest.name === "data-uri-to-buffer" &&
    manifest.version === "4.0.1" &&
    manifest.license === "MIT"
  ) {
    return [
      verifyRetainedNotice(
        resolve(packageRoot, "README.md"),
        "a7cc4332acfa1f9b6530e01aac77fefe74f2efa32579215fddaa473013f9a25c",
      ),
    ];
  }
  return retainedComponentNotices(repositoryRoot, manifest);
};

/**
 * Notices of code a package embeds from another project, kept outside its
 * root. pi-mcp adapts the MIT-licensed MCP TypeScript SDK. A changed or
 * missing notice fails the build until a reviewer pins the new hash.
 * @param {string} packageRoot
 * @param {{ name: string }} manifest
 * @returns {ReadonlyArray<string>}
 */
const embeddedNoticeFiles = (packageRoot, manifest) =>
  manifest.name === "@earendil-works/pi-mcp"
    ? [
        verifyRetainedNotice(
          resolve(
            packageRoot,
            "LICENSES/modelcontextprotocol-typescript-sdk.txt",
          ),
          "5e13dbbc1d120fc2a03cecde7c91424ae2d7de11b63d58ded2f4431e261ee50d",
        ),
      ]
    : [];

/** @param {{ name: string; version: string }} manifest */
const isPiRelease = (manifest) =>
  [
    "@earendil-works/chord",
    "@earendil-works/pi-agent-core",
    "@earendil-works/pi-ai",
    "@earendil-works/pi-codemode",
    "@earendil-works/pi-coding-agent",
    "@earendil-works/pi-mcp",
    "@earendil-works/pi-telemetry",
    "@earendil-works/pi-tui",
  ].includes(manifest.name) && manifest.version === "1.0.0";

/** @param {string} repositoryRoot
 * @param {{ name: string; version: string; license?: string }} manifest */
const retainedComponentNotices = (repositoryRoot, manifest) => {
  const piRelease = isPiRelease(manifest);
  const webhooksRelease =
    manifest.name === "standardwebhooks" && manifest.version === "1.1.1";
  if ((!piRelease && !webhooksRelease) || manifest.license !== "MIT") {
    throw new Error(`${manifest.name} does not ship a license or notice file.`);
  }
  const retained = piRelease ? piNotices : webhooksNotices;
  return retained.map(([name, digest]) =>
    verifyRetainedNotice(
      resolve(
        repositoryRoot,
        piRelease
          ? "scripts/release/notices/pi/1.0.0"
          : "scripts/release/notices/standardwebhooks/1.1.1",
        name,
      ),
      digest,
    ),
  );
};

/** @type {ReadonlyArray<readonly [string, string]>} */
const piNotices = [
  [
    "LICENSE",
    "0457f5bcec3b3b211605dfb5d1a49042fd638f3686a410fe099c24a25af13c48",
  ],
  [
    "PROVENANCE.txt",
    "18d9502da0510dcfbc4ac2dd97b93031595e39e1599049b75bab6838cc6cc7a7",
  ],
];
/** @type {ReadonlyArray<readonly [string, string]>} */
const webhooksNotices = [
  [
    "LICENSE",
    "5ec8c7b26b64d881a6706617bed25c049f97f2f35de034c756de8546fd6dbe27",
  ],
  [
    "PROVENANCE.txt",
    "f108de5e0ee95eb0cf146a5d7b5307f01198cc923dedd5d8f45d78dc750f0c60",
  ],
];

/**
 * @param {ReadonlyArray<string>} noticeFiles
 * @param {number} maximumAggregateBytes
 * @returns {ReadonlyMap<string, string>}
 */
export const readNoticeBodies = (noticeFiles, maximumAggregateBytes) => {
  const aggregateBytes = noticeFiles.reduce(
    (total, noticeFile) => total + statSync(noticeFile).size,
    0,
  );
  if (aggregateBytes > maximumAggregateBytes) {
    throw new Error("The notice files exceed their aggregate size bound.");
  }
  return new Map(
    noticeFiles.map((noticeFile) => {
      const body = readFileSync(noticeFile, "utf8").trim();
      if (body === "") {
        throw new Error(`${noticeFile} must contain a license or notice body.`);
      }
      return [noticeFile, body];
    }),
  );
};
