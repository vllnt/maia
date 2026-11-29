import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { installedReleaseManifest } from "../../release/index.js";
import type { ReleaseDefault } from "../install/index.js";

/** A build from source: it runs no release, so an install names one. */
export const SOURCE_BUILD: ReleaseDefault = installedReleaseManifest({
  version: "0.0.0",
});

const sha256 = (text: string) =>
  createHash("sha256").update(text).digest("hex");

const writeAgentPackage = async (directory: string): Promise<void> => {
  const agent = join(directory, "node_modules/@maiaos/agent");
  await mkdir(join(agent, "dist/managed-worker"), { recursive: true });
  await writeFile(
    join(agent, "package.json"),
    JSON.stringify({
      exports: Object.fromEntries([
        ["./managed-worker", "./dist/managed-worker/main.js"],
      ]),
      name: "@maiaos/agent",
      type: "module",
    }),
  );
  await writeFile(join(agent, "README.md"), "agent\n");
  await writeFile(join(agent, "dist/managed-worker/main.js"), "export {};\n");
};

const manifestFor = (
  files: { bundle: string; helper: string; main: string },
  version: string,
) =>
  JSON.stringify({
    application: {
      name: "@maiaos/node",
      path: "maia-node.mjs",
      sha256: sha256(files.bundle),
      version,
    },
    artifacts: [
      {
        path: "maia-node-main.mjs",
        role: "application-main",
        sha256: sha256(files.main),
      },
      {
        path: "maia-process-host-linux-x64",
        role: "native-helper",
        sha256: sha256(files.helper),
      },
    ],
    schemaVersion: "maia.release-manifest/v1",
  });

/**
 * A minimal linux-x64 stage: launcher, bundle, CLI, helper, manifest and the
 * agent package. `launcher` is the script the stage runs as `maia-node.mjs`.
 */
export const writeReleaseStage = async (
  directory: string,
  version = "0.0.0",
  launcher = "console.log('bundle');\n",
): Promise<string> => {
  await writeAgentPackage(directory);
  const files = {
    bundle: launcher,
    helper: "helper\n",
    main: "console.log('main');\n",
  };
  await writeFile(join(directory, "maia-node.mjs"), files.bundle);
  await writeFile(join(directory, "maia-node-main.mjs"), files.main);
  await writeFile(join(directory, "maia.mjs"), "console.log('cli');\n");
  await writeFile(join(directory, "maia-process-host-linux-x64"), files.helper);
  const manifest = join(directory, "maia-node.release.json");
  await writeFile(manifest, manifestFor(files, version));
  return manifest;
};
