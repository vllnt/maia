/**
 * TEST INFRASTRUCTURE. The Sessions of the seed that run on the stand-in
 * Codex (`codex-driver.ts`): each starts, then takes its turns one after the
 * other, each turn once the Session is idle again.
 */
import { EXECUTOR_IDS, type Session, type Turn } from "@maiaos/sdk";

import type { Fixture, SessionKey } from "../flows/fixture.ts";
import { stopUnlessEnded } from "../relay-tap/stop.ts";

import { inOrder, options, pollUntil, type SeedContext } from "./seed-steps.ts";

/** A Session the seed drives, by its id and the key that names its requests. */
export type Driven = SeedContext & {
  readonly id: string;
  readonly key: string;
};

/** Reads the Session until `done` holds; a timeout names its state and failure. */
export const sessionWhen = (
  { client, id, key }: Driven,
  done: (session: Session) => boolean,
) =>
  pollUntil<Session>({
    done,
    read: async (attempt) =>
      client
        .showSession(
          { sessionId: id },
          options(`show_${key}_${String(attempt)}`),
        )
        .then(({ session }) => session),
    stuck: ({ failure, state, status }) =>
      `Session ${key} stayed ${state}/${String(status)}: ${JSON.stringify(failure ?? {})}`,
  });

const SETTLED_TURN: ReadonlySet<Turn["state"]> = new Set([
  "completed",
  "failed",
  "interrupted",
  "outcome-unknown",
]);

/** Reads the turn until it settled. */
const turnSettled = ({ client, key }: Driven, turnId: string) =>
  pollUntil<Turn>({
    done: ({ state }) => SETTLED_TURN.has(state),
    read: async (attempt) =>
      client
        .showTurn({ turnId }, options(`turn_${key}_${String(attempt)}`))
        .then(({ turn }) => turn),
    stuck: ({ state }) => `Turn ${key} stayed ${state}.`,
  });

/**
 * Sends one turn once the Session is idle, and waits for its course: a
 * question leaves the Session waiting on a person, and any other turn settles.
 */
export const runTurn = async (session: Driven, words: string) => {
  const ready = await sessionWhen(
    session,
    ({ state, status }) => state === "running" && status !== "working",
  );
  const { turn } = await session.client.sendTurn(
    {
      commandId: `command_web_turn_${session.key}`,
      expectedRevision: ready.revision,
      input: { text: words, type: "text" },
      sessionId: session.id,
    },
    options(`send_${session.key}`),
  );
  await (words.startsWith("Ask:")
    ? sessionWhen(session, ({ status }) => status === "question")
    : turnSettled(session, turn.id));
};

/** How long the question must stay open for a test that shows it. */
const OPEN_FOR_MS = 3 * 60_000;

/** Answers the Session's open question (`approval.respond`), so it can ask again. */
const answerOpen = async ({ client, key }: Driven, approvalId: string) => {
  const { approval } = await client.showApproval(
    { approvalId },
    options(`approval_${key}`),
  );
  await client.respondToApproval(
    {
      answer: "Yes",
      approvalId,
      commandId: `command_web_answer_${key}`,
      decision: "answer",
      requestDigest: approval.requestDigest,
    },
    options(`answer_${key}`),
  );
};

/**
 * Keeps the Session asking a person for at least `OPEN_FOR_MS`. The Node
 * closes a question unanswered after 10 minutes (`APPROVAL_TTL_MILLISECONDS`),
 * the stand-in then replies "Answered: no answer", and a run of the specs
 * lasts longer than that. The seed answers a question about to close, then
 * asks it again.
 */
export const askAgain = async (session: Driven, question: string) => {
  const { session: current } = await session.client.showSession(
    { sessionId: session.id },
    options(`show_${session.key}`),
  );
  const prompt = current.status === "question" ? current.prompt : undefined;
  if (prompt !== undefined) {
    if (Date.parse(prompt.expiresAt) - Date.now() > OPEN_FOR_MS) return;
    await answerOpen(session, prompt.approvalId);
  }
  await runTurn(session, question);
};

/** Starts a created Session and runs its turns in order. */
export const runSession = async (
  session: Driven & { readonly revision: string },
  turns: readonly string[],
) => {
  await session.client.startSession(
    {
      commandId: `command_web_start_${session.key}`,
      expectedRevision: session.revision,
      sessionId: session.id,
    },
    options(`start_${session.key}`),
  );
  await inOrder(turns, (words, index) =>
    runTurn({ ...session, key: `${session.key}_${String(index)}` }, words),
  );
};

/** The Workspace a fixture Session belongs in, and whether its `run` takes place. */
export type FixtureTarget = SeedContext & {
  readonly codex: boolean;
  readonly workspaceId: string;
};

/** Creates one fixture Session; with `codex`, starts a `run` one and runs its turns. */
export const createFixtureSession = async (
  { client, codex, workspaceId }: FixtureTarget,
  { key, run, title }: Fixture,
): Promise<readonly [SessionKey, string]> => {
  const runs = codex ? run : undefined;
  const { session } = await client.createSession(
    {
      commandId: `command_web_session_${key}`,
      expectedRevision: "0",
      title,
      workspaceId,
      ...(runs === undefined ? {} : { executor: EXECUTOR_IDS.codex }),
      ...(runs?.worktree === true ? { worktree: { baseRef: "main" } } : {}),
    },
    options(`session_${key}`),
  );
  if (runs !== undefined)
    await runSession(
      { client, id: session.id, key, revision: session.revision },
      runs.turns,
    );
  return [key, session.id] as const;
};

/** The largest page of `inbox.list`. */
const INBOX_PAGE_SIZE = 50;

/** Stops a seeded Session at its current revision, unless it already ended. */
const stopSeeded = (client: SeedContext["client"], sessionId: string) =>
  stopUnlessEnded({
    show: async (attempt) => {
      const { session } = await client.showSession(
        { sessionId },
        options(`stop_show_${sessionId}_${String(attempt)}`),
      );
      return session;
    },
    stop: async (revision, attempt) =>
      client.stopSession(
        {
          commandId: `command_web_stop_${sessionId}`,
          expectedRevision: revision,
          sessionId,
        },
        options(`stop_${sessionId}_${String(attempt)}`),
      ),
  });

/**
 * One Session that runs more short turns than one Inbox page holds: each
 * finished turn leaves an item. It stops once they ran, so it holds none of
 * the stand-in's eight places (a switch runs two Sessions at once).
 */
export const fillInbox = async ({
  client,
  workspaceId,
}: SeedContext & { readonly workspaceId: string }) => {
  const { session } = await client.createSession(
    {
      commandId: "command_web_load_inbox",
      executor: EXECUTOR_IDS.codex,
      expectedRevision: "0",
      title: "Inbox filler",
      workspaceId,
    },
    options("load_inbox"),
  );
  const turns = Array.from(
    { length: INBOX_PAGE_SIZE - 10 },
    (_, index) => `Check ${String(index + 1)}`,
  );
  await runSession(
    { client, id: session.id, key: "load_inbox", revision: session.revision },
    turns,
  );
  await stopSeeded(client, session.id);
};
