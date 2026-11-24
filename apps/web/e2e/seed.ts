import { execFile } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";

import type { LocalNodeClient } from "@maiaos/sdk";

import {
  FIXTURES,
  type ProjectKey,
  PROJECTS,
  type SessionKey,
} from "./fixture.ts";

const run = promisify(execFile);

/** The ids of the seeded records, by the keys the specs use. */
export type Seeded = {
  readonly projects: Readonly<Record<ProjectKey, string>>;
  readonly sessions: ReadonlyMap<SessionKey, string>;
};

/** The id the Node gave a seeded Session. */
export const idOf = ({ sessions }: Seeded, key: SessionKey): string => {
  const id = sessions.get(key);
  if (id === undefined) throw new Error(`Session ${key} was not seeded.`);
  return id;
};

/** Runs Git in a repository with no user or system configuration and no hooks. */
const gitIn =
  (repository: string, root: string) =>
  (...arguments_: readonly string[]) =>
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

/** A one-commit repository the Node can register as a Project. */
const createRepository = async (
  root: string,
  name: string,
): Promise<string> => {
  const repository = join(root, "repositories", name);
  await mkdir(repository, { recursive: true });
  await writeFile(join(repository, "README.md"), `# ${name}\n`);
  const git = gitIn(repository, root);
  await git("init", "-b", "main");
  await git("add", "README.md");
  await git(
    "-c",
    "user.name=Web Fixture",
    "-c",
    "user.email=fixture@example.invalid",
    "commit",
    "-m",
    `Create ${name}`,
  );
  return repository;
};

const options = (name: string) => ({ messageId: `request_web_${name}` });

/** Registers a Project and returns its id and the id of its first Workspace. */
const registerProject = async (
  client: LocalNodeClient,
  root: string,
  key: ProjectKey,
) => {
  const { name } = PROJECTS[key];
  const { project } = await client.registerProject(
    {
      commandId: `command_web_project_${key}`,
      expectedRevision: "0",
      name,
      rootPath: await createRepository(root, key),
    },
    options(`project_${key}`),
  );
  const { items } = await client.listWorkspaces(
    { afterCursor: "0", limit: 20, projectId: project.id },
    options(`workspaces_${key}`),
  );
  const [workspace] = items;
  if (workspace === undefined)
    throw new Error(`Project ${name} has no Workspace.`);
  return { projectId: project.id, workspaceId: workspace.id };
};

type Registered = Awaited<ReturnType<typeof registerProject>>;

/** Creates each fixture Session in its Project's Workspace, one after the other, so the creation order is the order of `FIXTURES`. */
const createSessions = (
  client: LocalNodeClient,
  registered: Readonly<Record<ProjectKey, Registered>>,
) =>
  FIXTURES.reduce<Promise<ReadonlyMap<SessionKey, string>>>(
    async (previous, { key, project, title }) => {
      const done = await previous;
      const { session } = await client.createSession(
        {
          commandId: `command_web_session_${key}`,
          expectedRevision: "0",
          title,
          workspaceId: registered[project].workspaceId,
        },
        options(`session_${key}`),
      );
      return new Map([...done, [key, session.id]]);
    },
    Promise.resolve(new Map<SessionKey, string>()),
  );

/**
 * Registers the two Projects and creates every fixture Session through the
 * SDK. The test Node has no qualified host to start a process, so each
 * Session is a record the Node lists and does not run.
 */
export const seedNode = async (
  client: LocalNodeClient,
  root: string,
): Promise<Seeded> => {
  const registered = {
    docs: await registerProject(client, root, "docs"),
    web: await registerProject(client, root, "web"),
  };
  return {
    projects: {
      docs: registered.docs.projectId,
      web: registered.web.projectId,
    },
    sessions: await createSessions(client, registered),
  };
};
