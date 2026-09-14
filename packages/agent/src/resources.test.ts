import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { Effect } from "effect";

import {
  AgentResourceError,
  digestAgentResource,
  resolveAgentResourcePlan,
} from "./resources.js";

const withProject = async (
  run: (project: string, extension: string) => Promise<void>,
): Promise<void> => {
  const project = await mkdtemp(join(tmpdir(), "maia-agent-resources-"));
  const extension = join(project, ".maia", "agent", "extensions", "sample.ts");
  try {
    await mkdir(join(project, ".maia", "agent", "extensions"), {
      recursive: true,
    });
    await mkdir(join(project, "packages", "example"), { recursive: true });
    await writeFile(join(project, "AGENTS.md"), "root rules\n", "utf8");
    await writeFile(
      join(project, "packages", "example", "AGENTS.md"),
      "package rules\n",
      "utf8",
    );
    await writeFile(extension, "export default () => {};\n", "utf8");
    await run(project, extension);
  } finally {
    await rm(project, { force: true, recursive: true });
  }
};

const writeConfig = async (
  project: string,
  extensionDigest: string,
): Promise<void> => {
  await writeFile(
    join(project, ".maia", "maia.json"),
    `${JSON.stringify(
      {
        agent: {
          resources: {
            extensionPolicy: "explicit",
            extensionRoot: "agent/extensions",
            extensions: [{ path: "sample.ts", sha256: extensionDigest }],
            skills: [],
          },
          runtime: "pi",
          transport: "managed",
        },
        schemaVersion: 1,
      },
      undefined,
      2,
    )}\n`,
    "utf8",
  );
};

void test("loads only explicitly pinned project resources", async () => {
  await withProject(async (project, extension) => {
    await writeConfig(project, await digestAgentResource(extension));
    const plan = await Effect.runPromise(
      resolveAgentResourcePlan(join(project, "packages", "example")),
    );
    assert.deepEqual(plan.extensionPaths, [extension]);
    assert.deepEqual(
      plan.agentsFiles.map((file) => file.content),
      ["root rules\n", "package rules\n"],
    );
    assert.equal(plan.projectRoot, project);
  });
});

void test("fails closed when a pinned digest changes", async () => {
  await withProject(async (project, extension) => {
    await writeConfig(project, await digestAgentResource(extension));
    await writeFile(extension, "export default () => dangerous();\n", "utf8");
    await assert.rejects(
      Effect.runPromise(resolveAgentResourcePlan(project)),
      AgentResourceError,
    );
  });
});

void test("does not inspect configured extensions when they are disabled", async () => {
  await withProject(async (project, extension) => {
    await writeConfig(project, await digestAgentResource(extension));
    await writeFile(extension, "export default () => dangerous();\n", "utf8");

    const plan = await Effect.runPromise(
      resolveAgentResourcePlan(project, { extensions: false }),
    );

    assert.deepEqual(plan.extensionPaths, []);
    assert.deepEqual(
      plan.agentsFiles.map((file) => file.content),
      ["root rules\n"],
    );
  });
});
