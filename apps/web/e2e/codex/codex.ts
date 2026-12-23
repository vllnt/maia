/**
 * TEST INFRASTRUCTURE. What a Node needs before a Session of a Project runs
 * on the stand-in Codex: the Node authorizes the executable its environment
 * names, holds one account on the system's Codex home, the one kind of
 * account whose transcript it reads back, and grants that account to each
 * Project.
 */
import { EXECUTOR_IDS, type LocalNodeClient } from "@maiaos/sdk";

const options = (name: string) => ({ messageId: `request_web_codex_${name}` });

const grant = async (
  client: LocalNodeClient,
  connectionId: string,
  projectId: string,
) => {
  const preview = await client.previewConnectionGrant(
    {
      commandId: `command_web_codex_grant_${projectId}`,
      connectionId,
      granted: true,
      scope: { id: projectId, kind: "project" },
    },
    options("grant_preview"),
  );
  await client.confirmConnectionGrant(
    {
      commandId: preview.commandId,
      connectionId: preview.connectionId,
      expectedRevision: preview.expectedRevision,
      granted: preview.granted,
      inputDigest: preview.inputDigest,
      proof: preview.proof,
      scope: preview.scope,
    },
    options("grant_confirm"),
  );
};

const CONNECTION_NAME = "codex-web";

/** Grants the stand-in Codex's account to a Project a spec registered after the seed. */
export const grantCodex = async (
  client: LocalNodeClient,
  projectId: string,
) => {
  const { items } = await client.listConnections(
    { limit: 50 },
    options(`connections_${projectId}`),
  );
  const connection = items.find(({ name }) => name === CONNECTION_NAME);
  if (connection === undefined)
    throw new Error("The seed made no stand-in Codex account.");
  await grant(client, connection.connectionId, projectId);
};

/** Authorizes the stand-in Codex and grants one account on it to each Project. */
export const authorizeCodex = async (
  client: LocalNodeClient,
  projectIds: readonly string[],
) => {
  const { plan } = await client.planCodexIntegration(
    { integration: "codex" },
    options("plan"),
  );
  await client.applyCodexIntegration(
    { commandId: "command_web_codex_apply", planId: plan.planId },
    options("apply"),
  );
  const { connection } = await client.createConnection(
    {
      commandId: "command_web_codex_connection",
      configRootKind: "system-default",
      executor: EXECUTOR_IDS.codex,
      maxConcurrentSessions: 64,
      name: CONNECTION_NAME,
    },
    options("connection"),
  );
  await projectIds.reduce(async (previous, projectId) => {
    await previous;
    await grant(client, connection.connectionId, projectId);
  }, Promise.resolve());
};
