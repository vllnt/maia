import { execFile } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";

import type { LocalNodeClient } from "@maiaos/sdk";

const run = promisify(execFile);

/** The names the seeded records carry, so a spec can look for them. */
export const SEEDED = {
  project: "Web fixture",
  session: "Check the web app",
} as const;

/** A one-commit repository the Node can register as a Project. */
const createRepository = async (root: string): Promise<string> => {
  const repository = join(root, "repository");
  await mkdir(repository);
  await writeFile(join(repository, "README.md"), "# Web fixture\n");
  const git = (...arguments_: readonly string[]) =>
    run("git", ["-c", "core.hooksPath=/dev/null", ...arguments_], {
      cwd: repository,
      env: {
        ["GIT_CONFIG_GLOBAL"]: "/dev/null",
        ["GIT_CONFIG_NOSYSTEM"]: "1",
        ["HOME"]: root,
        ["NODE_ENV"]: "test",
        ["PATH"]: "/usr/bin:/bin",
      },
    });
  await git("init", "-b", "main");
  await git("add", "README.md");
  await git(
    "-c",
    "user.name=Web Fixture",
    "-c",
    "user.email=fixture@example.invalid",
    "commit",
    "-m",
    "Create the web fixture",
  );
  return repository;
};

const options = (name: string) => ({ messageId: `request_web_${name}` });

/**
 * Registers a Project and creates one Session in its Workspace through the
 * SDK. The test Node has no qualified host to start a process, so the Session
 * is a record the Node lists and does not run.
 */
export const seedNode = async (client: LocalNodeClient, root: string) => {
  const { project } = await client.registerProject(
    {
      commandId: "command_web_project",
      expectedRevision: "0",
      name: SEEDED.project,
      rootPath: await createRepository(root),
    },
    options("project"),
  );
  const { items } = await client.listWorkspaces(
    { afterCursor: "0", limit: 20, projectId: project.id },
    options("workspaces"),
  );
  const [workspace] = items;
  if (workspace === undefined)
    throw new Error(`Project ${SEEDED.project} has no Workspace.`);
  await client.createSession(
    {
      commandId: "command_web_session",
      expectedRevision: "0",
      title: SEEDED.session,
      workspaceId: workspace.id,
    },
    options("session"),
  );
};
