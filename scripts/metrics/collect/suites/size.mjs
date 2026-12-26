import { existsSync, lstatSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { gzipSync } from "node:zlib";

import { parse } from "yaml";

import { nodeBundleFiles } from "../../../lib/node-bundle-files.mjs";
import { runCommand } from "../../../lib/process.mjs";
import { readPayloadSizes } from "../../../lib/release/standalone-payload.mjs";
import { measureProtocolDeclarationGraph } from "../../../quality/arch/verify-protocol-public-declarations.mjs";
import { throwIfInterrupted } from "../checks/interrupt.mjs";
import { measured, unavailable } from "../checks/measurement.mjs";

/**
 * Size metrics: deterministic for one source revision on one platform. Each
 * reads built output and reports a metric as unavailable, with the fix,
 * when that output is missing.
 */

/** @typedef {import("../../snapshot/index.mjs").Measurement} Measurement */
/** @typedef {Readonly<{ name: string; path: string }>} WorkspacePackage */

const buildHint = "run pnpm build, or pass --build";

/**
 * The Node's code is two files, the launcher and the bundle; the metric sums them.
 * @param {string} root @returns {Measurement}
 */
const nodeSize = (root) => {
  const metric = "node.standalone.bytes";
  const paths = Object.values(nodeBundleFiles).map(
    (name) => `services/node/dist/bin/${name}`,
  );
  const missing = paths.find((path) => !existsSync(join(root, path)));
  return missing === undefined
    ? measured(
        metric,
        paths.reduce((sum, path) => sum + lstatSync(join(root, path)).size, 0),
      )
    : unavailable(metric, `${missing} is missing; ${buildHint}`);
};

const cliBinary = "apps/cli/dist/bin/maia.mjs";
const cliPayloadSizes = "apps/cli/dist/bin/maia.payload.meta.json";

/**
 * The CLI executable is a loader plus a brotli payload in base64 text. The
 * metric counts the loader and the payload, from the sizes the build wrote,
 * and fails when they are missing or describe another build.
 * @param {string} root @returns {Measurement}
 */
const cliSize = (root) => {
  const metric = "cli.standalone.bytes";
  const missing = [cliBinary, cliPayloadSizes].find(
    (path) => !existsSync(join(root, path)),
  );
  if (missing !== undefined) {
    return unavailable(metric, `${missing} is missing; ${buildHint}`);
  }
  const sizes = readPayloadSizes(
    join(root, cliBinary),
    join(root, cliPayloadSizes),
  );
  if (typeof sizes === "string") {
    return unavailable(metric, `${cliPayloadSizes} ${sizes}; ${buildHint}`);
  }
  return measured(metric, sizes.loaderBytes + sizes.payloadBytes);
};

/** @param {string} root @returns {ReadonlyArray<Measurement>} */
export const standaloneSizes = (root) => [cliSize(root), nodeSize(root)];

/** @param {unknown} value @returns {value is Record<string, unknown>} */
const isRecord = (value) =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * `npm pack --dry-run --json` output, the first record of the array.
 * @param {string} output
 * @returns {Readonly<{ entryCount: number; size: number; unpackedSize: number }>}
 */
export const parsePackOutput = (output) => {
  /** @type {unknown} */
  const parsed = JSON.parse(output);
  const record = Array.isArray(parsed)
    ? /** @type {unknown} */ (parsed[0])
    : parsed;
  if (
    !isRecord(record) ||
    typeof record.entryCount !== "number" ||
    typeof record.size !== "number" ||
    typeof record.unpackedSize !== "number"
  ) {
    throw new TypeError("npm pack returned no size inventory.");
  }
  return {
    entryCount: record.entryCount,
    size: record.size,
    unpackedSize: record.unpackedSize,
  };
};

const packMetrics = [
  "package.pack.bytes",
  "package.pack.unpacked_bytes",
  "package.pack.files",
];

/** @typedef {Readonly<{ entryCount: number; size: number; unpackedSize: number }>} PackSizes */

/**
 * The npm pack inventory, or why there is none.
 * @param {string} directory
 * @returns {Readonly<{ pack: PackSizes } | { reason: string }>}
 */
const packInventory = (directory) => {
  if (!existsSync(join(directory, "dist")))
    return { reason: "dist is missing" };
  const result = runCommand({
    arguments: ["pack", "--dry-run", "--json", "--ignore-scripts"],
    command: "npm",
    cwd: directory,
    maximumBufferBytes: 16 * 1024 * 1024,
    timeoutMilliseconds: 120_000,
  });
  throwIfInterrupted(result);
  return result.status === 0
    ? { pack: parsePackOutput(result.stdout) }
    : { reason: "npm pack failed" };
};

/** @param {string} root @param {WorkspacePackage} workspace @returns {ReadonlyArray<Measurement>} */
const packSizes = (root, workspace) => {
  const inventory = packInventory(join(root, workspace.path));
  if ("reason" in inventory) {
    const reason = `${workspace.path}: ${inventory.reason}; ${buildHint}`;
    return packMetrics.map((metric) =>
      unavailable(metric, reason, workspace.name),
    );
  }
  const { pack } = inventory;
  return [pack.size, pack.unpackedSize, pack.entryCount].map((value, index) =>
    measured(packMetrics[index] ?? "", value, workspace.name),
  );
};

/** @param {string} root @param {WorkspacePackage} workspace */
const isPublic = (root, workspace) => {
  /** @type {unknown} */
  const manifest = JSON.parse(
    readFileSync(join(root, workspace.path, "package.json"), "utf8"),
  );
  return isRecord(manifest) && manifest.private !== true;
};

/** @param {string} root @param {ReadonlyArray<WorkspacePackage>} workspaces @returns {ReadonlyArray<Measurement>} */
export const publicPackSizes = (root, workspaces) =>
  workspaces
    .filter((workspace) => isPublic(root, workspace))
    .flatMap((workspace) => packSizes(root, workspace));

/**
 * Regular files below a directory, without descending into symbolic links:
 * pnpm links each dependency into its dependents, and following the links
 * would count a package once per dependent.
 * @param {string} directory @returns {ReadonlyArray<string>}
 */
export const filesBelow = (directory) =>
  readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return filesBelow(path);
    return entry.isFile() ? [path] : [];
  });

/** @typedef {Readonly<{ content: Buffer; path: string }>} Bundle */

/**
 * Size measurements of the client's web bundles.
 * @param {ReadonlyArray<Bundle>} bundles @returns {ReadonlyArray<Measurement>}
 */
export const bundleSizes = (bundles) => {
  const total = (/** @type {(bundle: Bundle) => number} */ size) =>
    bundles.reduce((sum, bundle) => sum + size(bundle), 0);
  return [
    measured(
      "client.web.js.bytes",
      total(({ content }) => content.byteLength),
    ),
    measured(
      "client.web.js.gzip_bytes",
      total(({ content }) => gzipSync(content, { level: 9 }).byteLength),
    ),
    measured(
      "client.web.entry.bytes",
      total(({ content, path }) =>
        /\/entry-[^/]*\.js$/u.test(path) ? content.byteLength : 0,
      ),
    ),
    measured("client.web.js.files", bundles.length),
  ];
};

/**
 * The client's web JavaScript bundles: raw and gzip bytes, the entry bundle
 * and the chunk count.
 * @param {string} root @returns {ReadonlyArray<Measurement>}
 */
export const clientBundleSizes = (root) => {
  const directory = "apps/client/dist/_expo/static/js";
  if (!existsSync(join(root, directory))) {
    return [
      "client.web.js.bytes",
      "client.web.js.gzip_bytes",
      "client.web.entry.bytes",
      "client.web.js.files",
    ].map((metric) =>
      unavailable(metric, `${directory} is missing; ${buildHint}`),
    );
  }
  return bundleSizes(
    filesBelow(join(root, directory))
      .filter((path) => path.endsWith(".js"))
      .map((path) => ({ content: readFileSync(path), path })),
  );
};

/** @param {string} root @returns {ReadonlyArray<Measurement>} */
export const protocolDeclarationSizes = (root) => {
  const directory = join(root, "packages/protocol");
  /** @type {{ exports: Record<string, { types: string }> }} */
  const manifest = JSON.parse(
    readFileSync(join(directory, "package.json"), "utf8"),
  );
  return Object.entries(manifest.exports).flatMap(([key, target]) => {
    if (!existsSync(join(directory, target.types))) {
      return ["protocol.declarations.files", "protocol.declarations.bytes"].map(
        (metric) =>
          unavailable(
            metric,
            `packages/protocol/${target.types} is missing; ${buildHint}`,
            key,
          ),
      );
    }
    const graph = measureProtocolDeclarationGraph(
      join(directory, target.types),
      join(directory, "dist"),
    );
    return [
      measured("protocol.declarations.files", graph.files, key),
      measured("protocol.declarations.bytes", graph.bytes, key),
    ];
  });
};

/**
 * Bytes of installed package files, symbolic links excluded, so pnpm's
 * per-package links do not count twice.
 * @param {string} root @returns {Measurement}
 */
export const installSize = (root) => {
  const store = join(root, "node_modules/.pnpm");
  if (!existsSync(store)) {
    return unavailable(
      "repository.install.bytes",
      "node_modules/.pnpm is missing; run pnpm install",
    );
  }
  const bytes = filesBelow(store).reduce(
    (total, path) => total + lstatSync(path).size,
    0,
  );
  return measured("repository.install.bytes", bytes);
};

/** @param {string} root @returns {Measurement} */
export const lockfilePackages = (root) => {
  /** @type {unknown} */
  const lockfile = parse(readFileSync(join(root, "pnpm-lock.yaml"), "utf8"));
  const packages = isRecord(lockfile) ? lockfile.packages : undefined;
  return isRecord(packages)
    ? measured("repository.lockfile.packages", Object.keys(packages).length)
    : unavailable(
        "repository.lockfile.packages",
        "pnpm-lock.yaml has no packages section",
      );
};
