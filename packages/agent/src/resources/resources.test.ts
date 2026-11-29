import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { constants } from "node:fs";
import {
  mkdir,
  mkdtemp,
  open,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";

import { Effect, Option } from "effect";

import { MAX_AGENTS_FILE_BYTES } from "./agents-files.js";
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

const SENTINEL = "sentinel-outside-the-context-root";

/** A folder outside every project whose `AGENTS.md` holds the sentinel. */
const withOutside = async (
  run: (outside: string) => Promise<void>,
): Promise<void> => {
  const outside = await mkdtemp(join(tmpdir(), "maia-agent-outside-"));
  try {
    await writeFile(join(outside, "AGENTS.md"), SENTINEL, "utf8");
    await run(outside);
  } finally {
    await rm(outside, { force: true, recursive: true });
  }
};

const refusedOutsideLink = async (cwd: string): Promise<void> => {
  const error = await Effect.runPromise(
    Effect.flip(resolveAgentResourcePlan(cwd)),
  );
  assert.ok(error instanceof AgentResourceError);
  assert.match(error.message, /AGENTS\.md/u);
  assert.equal(error.message.includes(SENTINEL), false);
};

void test("refuses an AGENTS.md link that leaves the context root", async () => {
  await withProject(async (project) => {
    await withOutside(async (outside) => {
      await rm(join(project, "AGENTS.md"));
      await symlink(join(outside, "AGENTS.md"), join(project, "AGENTS.md"));
      await refusedOutsideLink(project);
    });
  });
});

void test("refuses an AGENTS.md inside a folder link that leaves the context root", async () => {
  await withProject(async (project, skill) => {
    await withOutside(async (outside) => {
      await writeConfig(project, await digestAgentResource(skill));
      const linked = join(project, "packages", "example");
      await rm(linked, { force: true, recursive: true });
      await symlink(outside, linked);
      await refusedOutsideLink(linked);
    });
  });
});

void test("reads an AGENTS.md link that stays inside the context root", async () => {
  await withProject(async (project) => {
    const linked = join(project, "packages", "example", "AGENTS.md");
    await rm(linked);
    await symlink(join(project, "AGENTS.md"), linked);
    await writeFile(join(project, ".git"), "", "utf8");
    const plan = await Effect.runPromise(
      resolveAgentResourcePlan(join(project, "packages", "example")),
    );
    assert.deepEqual(
      plan.agentsFiles.map((file) => file.content),
      ["root rules\n", "root rules\n"],
    );
  });
});

/** Ends a read that waits on a pipe: opens its write end, which fails when nothing reads. */
const releasePipe = (pipe: string): Promise<void> =>
  Effect.runPromise(
    Effect.ignore(
      Effect.tryPromise(async () => {
        const writer = await open(
          pipe,
          constants.O_WRONLY | constants.O_NONBLOCK,
        );
        await writer.close();
      }),
    ),
  );

void test("refuses an AGENTS.md that is a pipe inside the context root without waiting on it", async () => {
  await withProject(async (project) => {
    const pipe = join(project, "packages", "example", "AGENTS.md");
    await rm(pipe);
    execFileSync("mkfifo", [pipe]);
    try {
      const outcome = await Effect.runPromise(
        Effect.flip(resolveAgentResourcePlan(dirname(pipe))).pipe(
          Effect.timeoutOption("2 seconds"),
        ),
      );
      assert.ok(Option.isSome(outcome));
      assert.ok(outcome.value instanceof AgentResourceError);
      assert.match(outcome.value.message, /AGENTS\.md/u);
    } finally {
      await releasePipe(pipe);
    }
  });
});

void test("refuses an AGENTS.md over the byte limit and reads one at the limit", async () => {
  await withProject(async (project) => {
    const file = join(project, "AGENTS.md");
    await writeFile(file, "x".repeat(MAX_AGENTS_FILE_BYTES), "utf8");
    const plan = await Effect.runPromise(resolveAgentResourcePlan(project));
    assert.deepEqual(
      plan.agentsFiles.map(({ content }) => content.length),
      [MAX_AGENTS_FILE_BYTES],
    );
    await writeFile(file, "x".repeat(MAX_AGENTS_FILE_BYTES + 1), "utf8");
    const error = await Effect.runPromise(
      Effect.flip(resolveAgentResourcePlan(project)),
    );
    assert.ok(error instanceof AgentResourceError);
    assert.match(error.message, /AGENTS\.md/u);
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
