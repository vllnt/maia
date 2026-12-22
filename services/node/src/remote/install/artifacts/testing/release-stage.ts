import { createHash } from "node:crypto";
import { cp, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { Effect } from "effect";
import { afterEach } from "vitest";

import { platformLayer } from "../../../testing/host.js";
import { readReleaseArtifacts } from "../artifacts.js";

const AGENT = fileURLToPath(
  new URL("../../../../../../../packages/agent/", import.meta.url),
);
const roots: string[] = [];

/** Removes the release stages the file's tests made, after each test. */
export const useReleaseStages = (): void => {
  afterEach(async () => {
    await Promise.all(
      roots.splice(0).map((root) => rm(root, { force: true, recursive: true })),
    );
  });
};

export const sha256 = (text: string) =>
  createHash("sha256").update(text).digest("hex");

/** Paths below `panel/`, each with its content. */
type PanelFiles = readonly (readonly [path: string, body: string])[];

/** The local panel's build as a Node build places it in `panel/` beside the launcher. */
export const PANEL_FILES: PanelFiles = [
  ["assets/index-abc123.js", "export {};"],
  ["index.html", "<!doctype html>"],
];

type ReleaseOptions = {
  readonly cli?: boolean;
  readonly helper?: boolean;
  readonly helperDigest?: string;
  readonly main?: boolean;
  /** The files of `panel/` the manifest lists; none lists no panel. */
  readonly panel?: PanelFiles;
};

/** The worker package, copied from the workspace into the release. */
const copyAgent = async (root: string) => {
  const agent = join(root, "node_modules", "@maiaos", "agent");
  await mkdir(agent, { recursive: true });
  await Promise.all(
    ["package.json", "README.md", "dist"].map((entry) =>
      cp(join(AGENT, entry), join(agent, entry), { recursive: true }),
    ),
  );
};

const writePanel = (root: string, panel: PanelFiles) =>
  Promise.all(
    panel.map(async ([path, body]) => {
      await mkdir(dirname(join(root, "panel", path)), { recursive: true });
      await writeFile(join(root, "panel", path), body);
    }),
  );

/** Every file of the release except its manifest. */
const writeReleaseFiles = async (root: string, options: ReleaseOptions) => {
  await writeFile(join(root, "maia-node.mjs"), "bundle");
  if (options.main ?? true) {
    await writeFile(join(root, "maia-node-main.mjs"), "main");
  }
  if (options.cli ?? true) await writeFile(join(root, "maia.mjs"), "cli");
  await writeFile(join(root, "maia-process-host-linux-x64"), "helper");
  await writeFile(join(root, "node"), "runtime");
  await copyAgent(root);
  await writePanel(root, options.panel ?? []);
};

const MAIN_ARTIFACT = {
  bytes: 4,
  path: "services/node/dist/bin/maia-node-main.mjs",
  role: "application-main",
  sha256: sha256("main"),
};

const helperArtifacts = (options: ReleaseOptions) =>
  options.helper === false
    ? []
    : [
        {
          bytes: 6,
          path: "services/node/dist/bin/maia-process-host-linux-x64",
          role: "native-helper",
          sha256: options.helperDigest ?? sha256("helper"),
        },
      ];

const releaseManifest = (options: ReleaseOptions) => ({
  application: {
    name: "@maiaos/node",
    path: "services/node/dist/bin/maia-node.mjs",
    sha256: sha256("bundle"),
    version: "0.1.0-canary.2",
  },
  artifacts: [
    ...(options.panel ?? []).map(([path, body]) => ({
      bytes: Buffer.byteLength(body),
      path: `services/node/dist/bin/panel/${path}`,
      role: "panel",
      sha256: sha256(body),
    })),
    MAIN_ARTIFACT,
    ...helperArtifacts(options),
  ].filter(({ role }) => role !== "application-main" || options.main !== false),
  schemaVersion: "maia.release-manifest/v1",
});

/** A release directory laid out as a linux-x64 build plus its worker package. */
export const makeRelease = async (options: ReleaseOptions = {}) => {
  const root = await mkdtemp(join(tmpdir(), "maia-release-"));
  roots.push(root);
  await writeReleaseFiles(root, options);
  await writeFile(
    join(root, "maia-node.release.json"),
    JSON.stringify(releaseManifest(options)),
  );
  return root;
};

const npmPaths = (prefix: string, linked: boolean) => {
  const scope = join(prefix, "node_modules", "@maiaos");
  const store = (name: string) =>
    join(prefix, ".pnpm", `@maiaos+${name}@1`, "node_modules", "@maiaos");
  const real = (name: string) =>
    linked ? join(store(name), name) : join(scope, name);
  return { real, scope, store };
};

type NpmPaths = ReturnType<typeof npmPaths>;

const copyNodePackage = async (
  root: string,
  paths: NpmPaths,
  linked: boolean,
) => {
  await mkdir(paths.scope, { recursive: true });
  await mkdir(join(paths.real("node"), "dist", "bin"), { recursive: true });
  // The pnpm layout keeps the worker package beside the real Node package,
  // not inside the release directory.
  await cp(root, join(paths.real("node"), "dist", "bin"), {
    filter: (path) => !linked || !path.includes("node_modules"),
    recursive: true,
  });
  if (linked) {
    await cp(
      join(root, "node_modules", "@maiaos", "agent"),
      join(paths.store("node"), "agent"),
      { recursive: true },
    );
  }
};

const writeCliPackage = async (real: string, version: string) => {
  await mkdir(join(real, "dist", "bin"), { recursive: true });
  await writeFile(join(real, "package.json"), JSON.stringify({ version }));
  await writeFile(join(real, "dist", "bin", "maia.mjs"), "cli");
};

/**
 * `<prefix>/node_modules/@maiaos/node/dist/bin` holding the release, with
 * `@maiaos/cli` beside the Node package when `cliVersion` names one.
 * `linked` is the pnpm global layout: both are links into
 * `.pnpm/@maiaos+<name>@1/node_modules/@maiaos/`, and `@maiaos/agent` sits
 * beside the real Node package, not in the release directory.
 */
export const moveToNpmLayout = async (
  root: string,
  options: { readonly cliVersion?: string; readonly linked?: boolean } = {},
) => {
  const prefix = await mkdtemp(join(tmpdir(), "maia-npm-"));
  roots.push(prefix);
  const linked = options.linked === true;
  const paths = npmPaths(prefix, linked);
  await copyNodePackage(root, paths, linked);
  if (options.cliVersion !== undefined) {
    await writeCliPackage(paths.real("cli"), options.cliVersion);
  }
  if (linked) {
    await symlink(paths.real("node"), join(paths.scope, "node"));
    if (options.cliVersion !== undefined)
      await symlink(paths.real("cli"), join(paths.scope, "cli"));
  }
  return {
    agent: join(paths.store("node"), "agent"),
    bin: join(paths.scope, "node", "dist", "bin"),
  };
};

export const read = (root: string) =>
  Effect.runPromise(
    readReleaseArtifacts({
      releaseManifest: join(root, "maia-node.release.json"),
      runtime: join(root, "node"),
    }).pipe(Effect.provide(platformLayer)),
  );

export const readError = (root: string) =>
  Effect.runPromise(
    readReleaseArtifacts({
      releaseManifest: join(root, "maia-node.release.json"),
      runtime: join(root, "node"),
    }).pipe(Effect.flip, Effect.provide(platformLayer)),
  );
