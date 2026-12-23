/**
 * TEST INFRASTRUCTURE. The list benchmark's seed (`lists.bench.ts`): long
 * lists of every kind a person meets, made through the Node's public
 * operations on a fresh test Node, the same on every run:
 *
 * - 100 Projects, the first of them ("Bench 000") holding 300 Sessions and
 *   the other 200 Sessions spread over the rest: 500 Sessions in all;
 * - one chat on the stand-in Codex (`Fill:` in `codex-driver.ts`) of 2,000
 *   transcript items of mixed kinds, paged as a current Codex thread is;
 * - about 1,000 inbox items: each finished turn leaves one, and 6 Sessions
 *   take turns side by side (a test Node runs 8 stand-in Sessions at most).
 */
import { EXECUTOR_IDS } from "@maiaos/sdk";

import { authorizeCodex } from "../codex/codex.ts";
import { createRepository } from "../seed/seed.ts";
import { homesOf } from "../seed/seed-records.ts";
import { runSession } from "../seed/seed-sessions.ts";
import { options, type SeedContext } from "../seed/seed-steps.ts";
import type { TestNode } from "../stack/node.ts";

/** The counts the seed makes. */
export const BENCH = {
  /** Items of the long chat's transcript. */
  chatItems: 2000,
  /** Sessions that take the filler turns side by side. */
  inboxSessions: 6,
  /** Turns in all, each leaving one inbox item: the two chats' and the fillers'. */
  inboxTurns: 1000,
  projects: 100,
  sessions: 500,
  /** Sessions of the first Project, the chats and the fillers among them. */
  sessionsInFirst: 300,
} as const;

/** What the benchmark opens: ids the Node gave. */
export type BenchSeeded = {
  /** The long chat's Session. */
  readonly chat: string;
  /** The first Project, the one with the most Sessions. */
  readonly first: string;
  /** The Workspace container each Project sits in, by Project id. */
  readonly homes: Readonly<Record<string, string>>;
  readonly projects: readonly string[];
};

type Context = SeedContext & { readonly root: string };

type Registered = {
  readonly projectId: string;
  readonly workspaceId: string;
};

/** Runs `step` on each item, at most `width` at once, and keeps their order. */
const pooled = async <TItem, TResult>(
  items: readonly TItem[],
  width: number,
  step: (item: TItem) => Promise<TResult>,
): Promise<readonly TResult[]> => {
  const results = new Map<number, TResult>();
  const next = { index: 0 };
  const lane = async (): Promise<void> => {
    const index = next.index;
    next.index += 1;
    const item = items[index];
    if (index >= items.length || item === undefined) return;
    results.set(index, await step(item));
    return lane();
  };
  await Promise.all(Array.from({ length: width }, lane));
  return items.flatMap((_, index) => {
    const result = results.get(index);
    return result === undefined ? [] : [result];
  });
};

const counted = (count: number) =>
  Array.from({ length: count }, (_, index) => index);

const padded = (index: number) => String(index).padStart(3, "0");

/** Registers one Project on a fresh repository and returns its id and its first Workspace's. */
const registerProject = async (
  { client, root }: Context,
  index: number,
): Promise<Registered> => {
  const key = `bench_${padded(index)}`;
  const { project } = await client.registerProject(
    {
      commandId: `command_web_${key}`,
      expectedRevision: "0",
      name: `Bench ${padded(index)}`,
      rootPath: await createRepository(root, key),
    },
    options(`project_${key}`),
  );
  const { items } = await client.listWorkspaces(
    { afterCursor: "0", limit: 20, projectId: project.id },
    options(`workspaces_${key}`),
  );
  const workspace = items[0];
  if (workspace === undefined)
    throw new Error(`Project ${project.name} has no Workspace.`);
  return { projectId: project.id, workspaceId: workspace.id };
};

/** The Sessions the seed drives on the stand-in: the chat and the fillers. */
const DRIVEN = 1 + BENCH.inboxSessions;

/** The Project a record Session goes to: the first Project's share, then one each round the others. */
const projectOfRecord = (record: number) => {
  const inFirst = BENCH.sessionsInFirst - DRIVEN;
  return record < inFirst ? 0 : 1 + ((record - inFirst) % (BENCH.projects - 1));
};

/** The Sessions that hold a place in the lists and nothing more: no executor, no turn. */
const seedRecords = async (
  { client }: SeedContext,
  registered: readonly Registered[],
) =>
  pooled(counted(BENCH.sessions - DRIVEN), 4, async (record) => {
    const target = registered[projectOfRecord(record)];
    if (target === undefined) throw new Error("No such Project.");
    const key = `bench_session_${padded(record)}`;
    return client.createSession(
      {
        commandId: `command_web_${key}`,
        expectedRevision: "0",
        title: `Bench Session ${padded(record)}`,
        workspaceId: target.workspaceId,
      },
      options(key),
    );
  });

/** A Session on the stand-in Codex that runs `turns` in order. */
const drive = async (
  { client }: SeedContext,
  driven: {
    readonly key: string;
    readonly title: string;
    readonly turns: readonly string[];
    readonly workspaceId: string;
  },
) => {
  const { session } = await client.createSession(
    {
      commandId: `command_web_${driven.key}`,
      executor: EXECUTOR_IDS.codex,
      expectedRevision: "0",
      title: driven.title,
      workspaceId: driven.workspaceId,
    },
    options(driven.key),
  );
  await runSession(
    { client, id: session.id, key: driven.key, revision: session.revision },
    driven.turns,
  );
  return session.id;
};

/** The filler turns of one filler Session: the turns left after the chat's, split as evenly as they go. */
const fillerTurns = (session: number) => {
  const turns = BENCH.inboxTurns - 1;
  const share = Math.floor(turns / BENCH.inboxSessions);
  const count = share + (session < turns % BENCH.inboxSessions ? 1 : 0);
  return counted(count).map(
    (turn) => `Check ${String(session)}.${String(turn)}`,
  );
};

/** The chat, then the fillers side by side. */
const seedDriven = async (context: SeedContext, workspaceId: string) => {
  const chat = await drive(context, {
    key: "bench_chat",
    title: `Bench chat of ${String(BENCH.chatItems)}`,
    turns: [`Fill: ${String(BENCH.chatItems)}`],
    workspaceId,
  });
  await pooled(counted(BENCH.inboxSessions), BENCH.inboxSessions, (session) =>
    drive(context, {
      key: `bench_inbox_${String(session)}`,
      title: `Bench inbox ${String(session)}`,
      turns: fillerTurns(session),
      workspaceId,
    }),
  );
  return { chat };
};

/**
 * Seeds the benchmark's records on a fresh test Node started with the
 * stand-in Codex. Takes minutes: most of the time goes to the 1,000 turns.
 */
export const seedBench = async (node: TestNode): Promise<BenchSeeded> => {
  const context = { client: node.client, root: node.root };
  const registered = await pooled(counted(BENCH.projects), 4, (index) =>
    registerProject(context, index),
  );
  const first = registered[0];
  if (first === undefined) throw new Error("The seed registered no Project.");
  await authorizeCodex(node.client, [first.projectId]);
  await seedRecords(context, registered);
  const chats = await seedDriven(context, first.workspaceId);
  const projects = registered.map(({ projectId }) => projectId);
  const homes = await homesOf(
    context,
    Object.fromEntries(projects.map((id) => [id, id])),
  );
  return { ...chats, first: first.projectId, homes, projects };
};
