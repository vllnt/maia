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

/** A release directory laid out as a linux-x64 build plus its worker package. */
export const makeRelease = async (
  options: {
    readonly cli?: boolean;
    readonly helper?: boolean;
    readonly helperDigest?: string;
    readonly main?: boolean;
    /** The files of `panel/` the manifest lists; none lists no panel. */
    readonly panel?: PanelFiles;
  } = {},
) => {
  const root = await mkdtemp(join(tmpdir(), "maia-release-"));
  roots.push(root);
  await writeFile(join(root, "maia-node.mjs"), "bundle");
  if (options.main ?? true) {
    await writeFile(join(root, "maia-node-main.mjs"), "main");
  }
  if (options.cli ?? true) await writeFile(join(root, "maia.mjs"), "cli");
  await writeFile(join(root, "maia-process-host-linux-x64"), "helper");
  await writeFile(join(root, "node"), "runtime");
  const agent = join(root, "node_modules", "@maiaos", "agent");
  await mkdir(agent, { recursive: true });
  await Promise.all(
    ["package.json", "README.md", "dist"].map((entry) =>
      cp(join(AGENT, entry), join(agent, entry), { recursive: true }),
    ),
  );
  const panel = options.panel ?? [];
  await Promise.all(
    panel.map(async ([path, body]) => {
      await mkdir(dirname(join(root, "panel", path)), { recursive: true });
      await writeFile(join(root, "panel", path), body);
    }),
  );
  const manifest = {
    application: {
      name: "@maiaos/node",
      path: "services/node/dist/bin/maia-node.mjs",
      sha256: sha256("bundle"),
      version: "0.1.0-canary.2",
    },
    artifacts: [
      ...panel.map(([path, body]) => ({
        bytes: Buffer.byteLength(body),
        path: `services/node/dist/bin/panel/${path}`,
        role: "panel",
        sha256: sha256(body),
      })),
      {
        bytes: 4,
        path: "services/node/dist/bin/maia-node-main.mjs",
        role: "application-main",
        sha256: sha256("main"),
      },
      ...(options.helper === false
        ? []
        : [
            {
              bytes: 6,
              path: "services/node/dist/bin/maia-process-host-linux-x64",
              role: "native-helper",
              sha256: options.helperDigest ?? sha256("helper"),
            },
          ]),
    ].filter(
      ({ role }) => role !== "application-main" || options.main !== false,
    ),
    schemaVersion: "maia.release-manifest/v1",
  };
  await writeFile(
    join(root, "maia-node.release.json"),
    JSON.stringify(manifest),
  );
  return root;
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
  const scope = join(prefix, "node_modules", "@maiaos");
  const store = (name: string) =>
    join(prefix, ".pnpm", `@maiaos+${name}@1`, "node_modules", "@maiaos");
  const real = (name: string) =>
    linked ? join(store(name), name) : join(scope, name);
  await mkdir(scope, { recursive: true });
  await mkdir(join(real("node"), "dist", "bin"), { recursive: true });
  // The pnpm layout keeps the worker package beside the real Node package,
  // not inside the release directory.
  await cp(root, join(real("node"), "dist", "bin"), {
    filter: (path) => !linked || !path.includes("node_modules"),
    recursive: true,
  });
  if (linked) {
    await cp(
      join(root, "node_modules", "@maiaos", "agent"),
      join(store("node"), "agent"),
      { recursive: true },
    );
  }
  if (options.cliVersion !== undefined) {
    await mkdir(join(real("cli"), "dist", "bin"), { recursive: true });
    await writeFile(
      join(real("cli"), "package.json"),
      JSON.stringify({ version: options.cliVersion }),
    );
    await writeFile(join(real("cli"), "dist", "bin", "maia.mjs"), "cli");
  }
  if (options.linked === true) {
    await symlink(real("node"), join(scope, "node"));
    if (options.cliVersion !== undefined)
      await symlink(real("cli"), join(scope, "cli"));
  }
  return {
    agent: join(store("node"), "agent"),
    bin: join(scope, "node", "dist", "bin"),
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
