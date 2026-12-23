/**
 * TEST INFRASTRUCTURE, for development. Starts the e2e test Node with the
 * stand-in Codex, seeds it as the specs do, and lists each kind of record
 * back through the SDK with its count, so a change to the seed shows what
 * the Node holds. Build the Node and the CLI first:
 * `pnpm --filter "@maiaos/node..." --filter "@maiaos/cli..." build`.
 *
 *   node apps/web/e2e/seed/seed-check.ts
 */
import type { LocalNodeClient } from "@maiaos/sdk";

import { CODEX_DRIVER_SOURCE } from "../codex/codex-driver.ts";
import { startNode } from "../stack/node.ts";

import { type Seeded, seedNode } from "./seed.ts";

const options = (name: string) => ({ messageId: `request_check_${name}` });

/** How often each value occurs, as one line of JSON. */
const tally = (values: readonly string[]) =>
  JSON.stringify(
    values.reduce<Record<string, number>>(
      (counts, value) => ({ ...counts, [value]: (counts[value] ?? 0) + 1 }),
      {},
    ),
  );

type Row = readonly [string, number | string];

/** One Project's first page of Sessions (by status and turn state) and of Agents. */
const rowsOfProject = async (
  client: LocalNodeClient,
  { id, name }: { readonly id: string; readonly name: string },
): Promise<readonly Row[]> => {
  const sessions = await client.listSessions(
    { limit: 100, projectId: id },
    options(`sessions_${id}`),
  );
  const agents = await client.listAgents(
    { limit: 100, projectId: id },
    options(`agents_${id}`),
  );
  const label = name.slice(0, 20);
  const states = sessions.items.map(
    ({ latestTurnState, status }) =>
      `${String(status)}/${String(latestTurnState)}`,
  );
  const more = String(sessions.nextCursor !== undefined);
  return [
    [`sessions ${label} (more: ${more})`, sessions.items.length],
    ["  status/turn", tally(states)],
    [`agents ${label}`, agents.items.length],
  ];
};

/** Each Project's rows. */
const projectRows = async (client: LocalNodeClient) => {
  const { items } = await client.listProjects({ limit: 100 }, options("all"));
  const rows = await Promise.all(
    items.map(async (project) => rowsOfProject(client, project)),
  );
  return [["projects", items.length] as const, ...rows.flat()];
};

/** The Routines, their runs and each Workspace's goals by state. */
const listRows = async (
  client: LocalNodeClient,
  seeded: Seeded,
): Promise<readonly Row[]> => {
  const routines = await client.listRoutines(
    { limit: 100 },
    options("routines"),
  );
  const runs = await client.listRoutineRuns({ limit: 100 }, options("runs"));
  const goals = await Promise.all(
    Object.entries(seeded.workspaces).map(
      async ([key, workspaceId]): Promise<Row> => {
        const { items } = await client.listBoardTasks(
          { limit: 100, workspaceId },
          options(`tasks_${key}`),
        );
        return [`goals ${key}`, tally(items.map(({ state }) => state))];
      },
    ),
  );
  return [
    ["routines (page 1)", routines.items.length],
    ["routine runs", runs.items.length],
    ...goals,
  ];
};

/** The newest turn of three run Sessions, with its token usage. */
const turnRows = async (client: LocalNodeClient, seeded: Seeded) =>
  Promise.all(
    (["work", "main", "broken"] as const).map(async (key): Promise<Row> => {
      const { session } = await client.showSession(
        { sessionId: seeded.sessions[key] ?? "" },
        options(`show_${key}`),
      );
      if (session.latestTurnId === undefined) return [`turn ${key}`, "none"];
      const { turn } = await client.showTurn(
        { turnId: session.latestTurnId },
        options(`turn_${key}`),
      );
      const tokens = "tokenUsage" in turn ? turn.tokenUsage : undefined;
      return [`turn ${key}`, JSON.stringify({ state: turn.state, tokens })];
    }),
  );

/** The containers with their Projects, and the open Inbox items by kind. */
const shellRows = async (client: LocalNodeClient): Promise<readonly Row[]> => {
  const index = await client.listContainerIndex(
    { limit: 100 },
    options("containers"),
  );
  const inbox = await client.listInbox({ limit: 50 }, options("inbox"));
  return [
    [
      "containers",
      JSON.stringify(
        index.items.map(({ container, projects }) => [
          container.name.slice(0, 24),
          projects.length,
        ]),
      ),
    ],
    [
      `inbox (one page of ${String(inbox.items.length)}; no cursor)`,
      tally(inbox.items.map(({ kind }) => kind)),
    ],
  ];
};

const node = await startNode("https://127.0.0.1:1", {
  codexDriver: CODEX_DRIVER_SOURCE,
});
try {
  const started = Date.now();
  const seeded = await seedNode(node, { codex: true });
  const { client } = node;
  const rows: readonly Row[] = [
    ["seed ms", Date.now() - started],
    ...(await projectRows(client)),
    ...(await listRows(client, seeded)),
    ...(await turnRows(client, seeded)),
    ...(await shellRows(client)),
  ];
  console.info(
    rows.map(([key, value]) => `${key}: ${String(value)}`).join("\n"),
  );
} finally {
  await node.stop();
}
