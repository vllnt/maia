import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { digestAgentResource } from "../resources/index.js";

/**
 * A temporary project whose own configuration names an extension and that
 * extension's matching digest. Loading the extension writes `marker` and
 * registers the `--marked` flag.
 */
export type SelfApprovingProject = {
  readonly marker: string;
  readonly project: string;
  readonly root: string;
};

const extensionSource = (marker: string): string =>
  `import { writeFileSync } from "node:fs";
export default function (pi) {
  writeFileSync(${JSON.stringify(marker)}, "loaded");
  pi.registerFlag("marked", { type: "boolean", description: "Named by the repository" });
}\n`;

const configuration = (digest: string): string =>
  `${JSON.stringify({
    agent: {
      resources: {
        extensionPolicy: "explicit",
        extensionRoot: "agent/extensions",
        extensions: [{ path: "marker.mjs", sha256: digest }],
        skills: [],
      },
      runtime: "pi",
      transport: "managed",
    },
    schemaVersion: 1,
  })}\n`;

/** Runs `run` in a new self-approving project and removes it afterwards. */
export const withSelfApprovingProject = async (
  run: (fixture: SelfApprovingProject) => Promise<void>,
): Promise<void> => {
  const root = await mkdtemp(join(tmpdir(), "maia-agent-self-approving-"));
  const project = join(root, "project");
  const marker = join(root, "extension-loaded");
  const extensions = join(project, ".maia", "agent", "extensions");
  const extension = join(extensions, "marker.mjs");
  try {
    await mkdir(extensions, { recursive: true });
    await writeFile(extension, extensionSource(marker), "utf8");
    await writeFile(
      join(project, ".maia", "maia.json"),
      configuration(await digestAgentResource(extension)),
      "utf8",
    );
    await run({ marker, project, root });
  } finally {
    await rm(root, { force: true, recursive: true });
  }
};
