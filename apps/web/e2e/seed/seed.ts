import { execFile } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";

import { EXECUTOR_IDS } from "@maiaos/sdk";

import { authorizeCodex } from "../codex/codex.ts";
import {
  AGENTS,
  type CONTAINERS,
  FIXTURES,
  type GOALS,
  LOAD_COUNT,
  loadName,
  LONG_TITLE,
  longName,
  type ProjectKey,
  PROJECTS,
  ROUTINES,
  type SessionKey,
} from "../flows/fixture.ts";

import {
  createAgent,
  createGoal,
  createRoutine,
  disableRoutine,
  homesOf,
  runRoutine,
  seedContainers,
  seedGoals,
} from "./seed-records.ts";
import { createFixtureSession, fillInbox } from "./seed-sessions.ts";
import { inOrder, options, type SeedContext } from "./seed-steps.ts";

const run = promisify(execFile);

/** The ids of the seeded records, by the keys the specs use. */
export type Seeded = {
  readonly agents: Readonly<Record<keyof typeof AGENTS, string>>;
  /** The containers (the shell's Workspaces) by key, and the Project made in `team`. */
  readonly containers: Readonly<Record<keyof typeof CONTAINERS, string>> & {
    readonly teamProject: string;
  };
  readonly goals: Readonly<Record<keyof typeof GOALS, string>>;
  /** The container (the shell's Workspace, the URL's `/w/<id>`) each Project sits in. */
  readonly homes: Readonly<Record<ProjectKey, string>>;
  readonly projects: Readonly<Record<ProjectKey, string>>;
  readonly routines: Readonly<Record<keyof typeof ROUTINES, string>>;
  readonly sessions: Readonly<Partial<Record<SessionKey, string>>>;
  /** The Workspace of each Project, where its Sessions and board live. */
  readonly workspaces: Readonly<Record<ProjectKey, string>>;
};

/** What a run seeds besides the Projects and their fixture Sessions. */
export type SeedOptions = {
  /**
   * Starts the `run` Sessions on the stand-in Codex and runs their turns,
   * after it authorizes the stand-in for every Project. Needs a Node started
   * with `codexDriver`. Without it every Session stays a record.
   */
  readonly codex?: boolean;
};

/** The id the Node gave a seeded Session. */
export const idOf = ({ sessions }: Seeded, key: SessionKey): string => {
  const id = sessions[key];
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

/** A one-commit repository the Node can register as a Project, in `folder` under `root`. */
export const createRepository = async (
  root: string,
  name: string,
  folder = "repositories",
): Promise<string> => {
  const repository = join(root, folder, name);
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

/** A repository under `code` whose origin is `origin`, as a clone of it would be. */
export const createCheckout = async (
  root: string,
  name: string,
  origin: string,
): Promise<string> => {
  const repository = await createRepository(root, name, "code");
  await gitIn(repository, root)("remote", "add", "origin", origin);
  return repository;
};

/** Registers a Project and returns its id and the id of its first Workspace. */
const registerProject = async (
  { client, root }: SeedContext & { readonly root: string },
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

/** The most Routines a Project holds that are not disabled. */
const ROUTINES_PER_PROJECT = 20;

const YEARLY = { expression: "0 6 1 1 *", timezone: "UTC" } as const;

/** The numbered items of the Load Project, then -1 for the one under the longest name. */
const LOAD_ITEMS = [
  ...Array.from({ length: LOAD_COUNT }, (_, index) => index),
  -1,
];

const loadKey = (index: number) => `load_${String(index)}`;

const loadNameOf = (kind: string, index: number) =>
  index === -1 ? longName(kind) : loadName(kind, index);

/** The Load Project's Sessions: records, numbered, then one under the longest title. */
const seedLoadSessions = async ({ client }: SeedContext, workspaceId: string) =>
  inOrder(LOAD_ITEMS, (index) =>
    client.createSession(
      {
        commandId: `command_web_load_session_${String(index)}`,
        expectedRevision: "0",
        title: index === -1 ? LONG_TITLE : loadName("Session", index),
        workspaceId,
      },
      options(`load_session_${String(index)}`),
    ),
  );

/**
 * The Load Project's Routines, paused. A Project holds at most 20 that are
 * not disabled, so the seed disables the first ones it makes.
 */
const seedLoadRoutines = async (context: SeedContext, projectId: string) =>
  inOrder(LOAD_ITEMS, async (index) => {
    const routine = await createRoutine(context, loadKey(index), {
      name: loadNameOf("Routine", index),
      paused: true,
      schedule: YEARLY,
      template: {
        executor: EXECUTOR_IDS.codex,
        projectId,
        prompt: "Hold a place in the list.",
      },
    });
    if (index !== -1 && index <= LOAD_COUNT - ROUTINES_PER_PROJECT)
      await disableRoutine(context, routine, loadKey(index));
  });

/**
 * The Load Project: more Sessions, Agents, Routines and goals than one page
 * of each list holds, plus one of each under the longest name the Node
 * takes; with `codex`, more finished turns than one Inbox page holds.
 */
const seedLoad = async (
  context: SeedContext & { readonly codex: boolean },
  { projectId, workspaceId }: Registered,
) => {
  if (context.codex) await fillInbox({ ...context, workspaceId });
  await seedLoadSessions(context, workspaceId);
  await inOrder(LOAD_ITEMS, (index) =>
    createAgent(
      { ...context, projectId },
      {
        instruction: "Hold a place in the list.",
        key: loadKey(index),
        name: loadNameOf("Agent", index),
      },
    ),
  );
  await seedLoadRoutines(context, projectId);
  await inOrder(LOAD_ITEMS, (index) =>
    createGoal(
      { ...context, workspaceId },
      loadKey(index),
      loadNameOf("Goal", index),
    ),
  );
};

/** The Web Project's two Routines: a daily one that runs once now, and a paused one an Agent owns. */
const seedRoutines = async (
  context: SeedContext & { readonly codex: boolean },
  {
    agentId,
    projectId,
  }: { readonly agentId: string; readonly projectId: string },
) => {
  const triage = await createRoutine(context, "triage", {
    name: ROUTINES.triage.name,
    schedule: { expression: "0 9 * * *", timezone: "UTC" },
    template: {
      executor: EXECUTOR_IDS.codex,
      projectId,
      prompt: ROUTINES.triage.prompt,
    },
  });
  const digest = await createRoutine(context, "digest", {
    name: ROUTINES.digest.name,
    paused: true,
    schedule: YEARLY,
    template: {
      agentId,
      mode: "new",
      projectId,
      prompt: ROUTINES.digest.prompt,
    },
  });
  if (context.codex) await runRoutine(context, triage, "triage");
  return { digest: digest.id, triage: triage.id };
};

/** The Projects in creation order: Docs, Web, then Load. */
const registerProjects = async (
  context: SeedContext & { readonly root: string },
): Promise<Readonly<Record<ProjectKey, Registered>>> => {
  const documentation = await registerProject(context, "docs");
  const web = await registerProject(context, "web");
  const load = await registerProject(context, "load");
  return { docs: documentation, load, web };
};

/** The Web Project's Agents, by key. */
const seedAgents = async (context: SeedContext, projectId: string) => ({
  reviewer: await createAgent(
    { ...context, projectId },
    { ...AGENTS.reviewer, key: "reviewer" },
  ),
  triager: await createAgent(
    { ...context, projectId },
    { ...AGENTS.triager, key: "triager" },
  ),
});

/** The Web Project's Agents, Routines and goals. */
const seedWeb = async (
  context: SeedContext & { readonly codex: boolean },
  { projectId, workspaceId }: Registered,
) => {
  const agents = await seedAgents(context, projectId);
  const routines = await seedRoutines(context, {
    agentId: agents.reviewer,
    projectId,
  });
  const goals = await seedGoals({ ...context, workspaceId }, agents.reviewer);
  return { agents, goals, routines };
};

/** One field of each registered Project, by key. */
const eachProject = (
  registered: Readonly<Record<ProjectKey, Registered>>,
  field: keyof Registered,
) => ({
  docs: registered.docs[field],
  load: registered.load[field],
  web: registered.web[field],
});

/** One Project of a bare Node: its id, its home (the URL's `/w/<id>`) and its folder. */
export type BareProject = {
  readonly folder: string;
  readonly home: string;
  readonly projectId: string;
};

/**
 * A Node with the Web and Docs Projects and no other record, for a spec
 * that changes the Node or a Project under it. With `codex`, the stand-in
 * Codex runs the Projects it names; the others get no Connection.
 */
export const seedBare = async (
  context: SeedContext & { readonly root: string },
  codex: readonly ProjectKey[] = [],
): Promise<Readonly<Record<"docs" | "web", BareProject>>> => {
  const documentation = await registerProject(context, "docs");
  const web = await registerProject(context, "web");
  const projects = { docs: documentation.projectId, web: web.projectId };
  if (codex.length > 0)
    await authorizeCodex(
      context.client,
      codex.flatMap((key) => (key === "load" ? [] : [projects[key]])),
    );
  const homes = await homesOf(context, projects);
  const folderOf = (key: "docs" | "web") =>
    join(context.root, "repositories", key);
  return {
    docs: {
      folder: folderOf("docs"),
      home: homes.docs,
      projectId: projects.docs,
    },
    web: { folder: folderOf("web"), home: homes.web, projectId: projects.web },
  };
};

/**
 * Registers the Projects and creates through the SDK every fixture Session,
 * the Agents, the Routines, the goals and the containers; with `codex`,
 * runs the `run` Sessions' turns and one Routine run on the stand-in Codex.
 * Every command id stays the same from run to run and every step runs in
 * order, so two seeds of fresh Nodes hold the same records.
 */
export const seedNode = async (
  context: SeedContext & { readonly root: string },
  { codex = false }: SeedOptions = {},
): Promise<Seeded> => {
  const registered = await registerProjects(context);
  const projects = eachProject(registered, "projectId");
  if (codex)
    await authorizeCodex(context.client, [
      projects.docs,
      projects.web,
      projects.load,
    ]);
  const sessions = await inOrder(FIXTURES, async (fixture) => {
    const { workspaceId } = registered[fixture.project];
    return createFixtureSession({ ...context, codex, workspaceId }, fixture);
  });
  const web = await seedWeb({ ...context, codex }, registered.web);
  await seedLoad({ ...context, codex }, registered.load);
  return {
    ...web,
    containers: await seedContainers(context),
    homes: await homesOf(context, projects),
    projects,
    sessions: Object.fromEntries(sessions),
    workspaces: eachProject(registered, "workspaceId"),
  };
};
