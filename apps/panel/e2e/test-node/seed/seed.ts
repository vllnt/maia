import { execFile } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";

import type { LocalNodeClient } from "@maiaos/sdk";

import { seedAreas } from "./areas.js";

const run = promisify(execFile);

/** The names the seeded records carry, so a spec can look for them. */
export const SEEDED = {
  agent: "Panel reviewer",
  project: "Panel fixture",
  routine: "Panel routine",
} as const;

const GIT_ARGUMENTS = [
  ["init", "-b", "main"],
  ["add", "README.md"],
  [
    "-c",
    "user.name=Panel Fixture",
    "-c",
    "user.email=fixture@example.invalid",
    "commit",
    "-m",
    "Create the panel fixture",
  ],
] as const;

/** A one-commit repository the Node can register as a Project. */
const createRepository = async (root: string): Promise<string> => {
  const repository = join(root, "repository");
  await mkdir(repository);
  await writeFile(join(repository, "README.md"), "# Panel fixture\n");
  const environment = {
    ["GIT_CONFIG_GLOBAL"]: "/dev/null",
    ["GIT_CONFIG_NOSYSTEM"]: "1",
    ["HOME"]: root,
    ["PATH"]: "/usr/bin:/bin",
  };
  await GIT_ARGUMENTS.reduce<Promise<unknown>>(
    (previous, arguments_) =>
      previous.then(() =>
        run("git", ["-c", "core.hooksPath=/dev/null", ...arguments_], {
          cwd: repository,
          env: environment,
        }),
      ),
    Promise.resolve(),
  );
  return repository;
};

const options = (name: string) => ({ messageId: `request_panel_${name}` });

const registerProject = async (client: LocalNodeClient, root: string) => {
  const registered = await client.registerProject(
    {
      commandId: "command_panel_project",
      expectedRevision: "0",
      name: SEEDED.project,
      rootPath: await createRepository(root),
    },
    options("project"),
  );
  return registered.project.id;
};

const createAgent = async (client: LocalNodeClient, projectId: string) => {
  const agent = {
    change: {
      kind: "create",
      projectId,
      spec: {
        accountableActorId: "actor_local_user",
        harness: "claude-code",
        instruction: "Review the open pull requests every morning.",
        name: SEEDED.agent,
        placement: "local",
      },
    },
    commandId: "command_panel_agent",
  } as const;
  const preview = await client.previewAgentChange(
    agent,
    options("agent_preview"),
  );
  await client.confirmAgentChange(
    { ...agent, inputDigest: preview.inputDigest, proof: preview.proof },
    options("agent_confirm"),
  );
};

const createRoutine = async (client: LocalNodeClient, projectId: string) => {
  const routine = {
    commandId: "command_panel_routine",
    name: SEEDED.routine,
    schedule: { expression: "0 9 * * *", timezone: "UTC" },
    template: {
      executor: "codex-cli",
      projectId,
      prompt: "Triage the open issues.",
    },
  } as const;
  const preview = await client.previewRoutineCreate(
    routine,
    options("routine_preview"),
  );
  await client.confirmRoutineCreate(
    { ...routine, inputDigest: preview.inputDigest, proof: preview.proof },
    options("routine_confirm"),
  );
};

/**
 * Seeds a Project, an Agent and a Routine through the SDK's operations, each
 * change after its preview, then runs each feature area's own seed
 * (`seed-<area>.ts`) and names the areas that seeded. A Session starts a
 * process, which the test Node has no qualified host for, so the Node holds no
 * Session or Interaction and the Interactions screen shows its empty state.
 */
export const seedNode = async (client: LocalNodeClient, root: string) => {
  const projectId = await registerProject(client, root);
  await createAgent(client, projectId);
  await createRoutine(client, projectId);
  return seedAreas({ client, projectId, root });
};
