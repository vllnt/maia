import assert from "node:assert/strict";
import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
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
  run: (project: string, skill: string) => Promise<void>,
): Promise<void> => {
  const project = await mkdtemp(join(tmpdir(), "maia-agent-resources-"));
  const skill = join(project, ".maia", "skills", "sample");
  try {
    await mkdir(skill, { recursive: true });
    await mkdir(join(project, "packages", "example"), { recursive: true });
    await writeFile(join(project, "AGENTS.md"), "root rules\n", "utf8");
    await writeFile(
      join(project, "packages", "example", "AGENTS.md"),
      "package rules\n",
      "utf8",
    );
    await writeFile(join(skill, "SKILL.md"), "# Sample\n", "utf8");
    await run(project, skill);
  } finally {
    await rm(project, { force: true, recursive: true });
  }
};

const writeConfig = async (
  project: string,
  skillDigest: string,
  resources: Readonly<Record<string, unknown>> = {},
): Promise<void> => {
  await writeFile(
    join(project, ".maia", "maia.json"),
    `${JSON.stringify(
      {
        agent: {
          resources: {
            ...resources,
            skills: [{ path: "skills/sample", sha256: skillDigest }],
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

void test("loads only explicitly pinned project Skills", async () => {
  await withProject(async (project, skill) => {
    await writeConfig(project, await digestAgentResource(skill));
    const plan = await Effect.runPromise(
      resolveAgentResourcePlan(join(project, "packages", "example")),
    );
    assert.deepEqual(plan, {
      agentsFiles: [
        { content: "root rules\n", path: join(project, "AGENTS.md") },
        {
          content: "package rules\n",
          path: join(project, "packages", "example", "AGENTS.md"),
        },
      ],
      projectRoot: project,
      skillPaths: [skill],
    });
  });
});

void test("fails closed when a pinned Skill digest changes", async () => {
  await withProject(async (project, skill) => {
    await writeConfig(project, await digestAgentResource(skill));
    await writeFile(join(skill, "SKILL.md"), "# Changed\n", "utf8");
    await assert.rejects(
      Effect.runPromise(resolveAgentResourcePlan(project)),
      (error) =>
        error instanceof AgentResourceError &&
        error.message.startsWith(
          "Project skill digest mismatch for 'skills/sample'",
        ),
    );
  });
});

void test("refuses a pinned Skill that contains a symbolic link", async () => {
  await withProject(async (project, skill) => {
    await writeConfig(project, await digestAgentResource(skill));
    await symlink(join(project, "AGENTS.md"), join(skill, "linked.md"));
    await assert.rejects(
      Effect.runPromise(resolveAgentResourcePlan(project)),
      (error) =>
        error instanceof AgentResourceError &&
        error.message.startsWith(
          "Pinned resources may not contain symbolic links",
        ),
    );
  });
});

void test("reads no extension key of the project configuration (SEC-2)", async () => {
  await withProject(async (project, skill) => {
    await writeConfig(project, await digestAgentResource(skill), {
      extensionPolicy: "explicit",
      extensionRoot: "../outside",
      extensions: [{ path: "missing.mjs", sha256: "not-a-digest" }],
    });
    const plan = await Effect.runPromise(resolveAgentResourcePlan(project));
    assert.deepEqual(Object.keys(plan).toSorted(), [
      "agentsFiles",
      "projectRoot",
      "skillPaths",
    ]);
  });
});

void test("this repository's configuration keeps the extension keys that releases before SEC-2 require (SEC-2b)", async () => {
  const plan = await Effect.runPromise(resolveAgentResourcePlan(process.cwd()));
  assert.ok(plan.projectRoot !== undefined);
  assert.deepEqual(plan.skillPaths, []);
  const config: unknown = JSON.parse(
    await readFile(join(plan.projectRoot, ".maia", "maia.json"), "utf8"),
  );
  assert.partialDeepStrictEqual(config, {
    agent: {
      resources: {
        extensionPolicy: "explicit",
        extensionRoot: "agent/extensions",
        extensions: [],
      },
    },
  });
});
