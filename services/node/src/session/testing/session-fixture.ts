import { connectLocalNode } from "@maiaos/sdk/node";
import * as Predicate from "effect/Predicate";

import {
  type BuiltSessionNode,
  describeBuiltSessionNode,
  parseBuiltSessionResult,
  runBuiltSessionCli,
} from "./built-session-node.js";
import { initializeSessionGitRepository } from "./git-repository.js";

const requireSuccessfulCli = (
  node: BuiltSessionNode,
  output: Awaited<ReturnType<typeof runBuiltSessionCli>>,
): void => {
  if (output.code !== 0) {
    throw new Error(`${output.stderr}\n${describeBuiltSessionNode(node)}`);
  }
};

const registerProject = async (
  node: BuiltSessionNode,
  commandPrefix: string,
  repositoryDirectoryName: string,
): Promise<{
  readonly repositoryPath: string;
  readonly workspaceId: string;
}> => {
  const repository = await initializeSessionGitRepository(
    node.root,
    repositoryDirectoryName,
  );
  const output = await runBuiltSessionCli(node, [
    "project",
    "add",
    repository,
    "--command-id",
    `${commandPrefix}_project`,
    "--json",
  ]);
  requireSuccessfulCli(node, output);
  const registration = parseBuiltSessionResult(output.stdout);
  if (
    !Predicate.isObject(registration) ||
    typeof registration.workspaceId !== "string"
  ) {
    throw new TypeError("The workspace registration result is invalid.");
  }
  return { repositoryPath: repository, workspaceId: registration.workspaceId };
};

const createSession = async (
  node: BuiltSessionNode,
  commandPrefix: string,
  workspaceId: string,
): Promise<string> => {
  const connection = await connectLocalNode({
    profile: "default",
    runtimeRootOverride: node.root,
  });
  const creation = await connection.client.createSession(
    {
      commandId: `${commandPrefix}_create`,
      expectedRevision: "0",
      profile: "codex",
      runtime: "codex",
      workspaceId,
    },
    { messageId: `${commandPrefix}_create_request` },
  );
  return creation.session.id;
};

export const createBuiltIdleSession = async (
  node: BuiltSessionNode,
  commandPrefix: string,
  repositoryDirectoryName = "repository",
): Promise<{
  readonly repositoryPath: string;
  readonly sessionId: string;
  readonly workspaceId: string;
}> => {
  const { repositoryPath, workspaceId } = await registerProject(
    node,
    commandPrefix,
    repositoryDirectoryName,
  );
  return {
    repositoryPath,
    sessionId: await createSession(node, commandPrefix, workspaceId),
    workspaceId,
  };
};
