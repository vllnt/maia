import { writeFileSync } from "node:fs";

import { createLocalNodeClient } from "@maiaos/sdk";
import { createBrowserTransport } from "@maiaos/sdk/browser";
import { Clock, type Duration, Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect, it } from "vitest";

import {
  Connection,
  type ConnectionService,
  makeConnection,
} from "../connection";
import { makeReadGate } from "../connection";
import { readsOf, stepOf } from "../host";
import {
  failedWith,
  fakePage,
  listed,
  projectRecord,
  type Sent,
  sessionRecord,
  succeeded,
} from "../testing/fake-page";
import { connectionRecord, gatewayRecord } from "../testing/usage-fixtures";

import { readChangedFiles } from "./chat";
import { makePickerSource } from "./picker";
import { makeReadCache, readSnapshot, readTranscript } from "./read";
import { readRequests } from "./requests";
import {
  makeReadingSessions,
  readRowPullRequests,
  readSessionReview,
} from "./review";
import { readSettings } from "./settings";

/**
 * TEST HARNESS. Counts the requests a signed-in page sends the Node in one
 * minute, by operation, with each live source the page mounts following its
 * own schedule on a test clock. The fake Node seeds a Workspace like the
 * screenshot Node (a Project with 106 Sessions, a Session with 1,234
 * history messages, two vendor accounts and a gateway). It holds every
 * answer until the page has sent all it sends at that moment, so the reads
 * of one moment overlap as far as they can, and turns a request away with
 * 429 `saturated` while nine others run, as the Node's admission does.
 */

const NODE_SLOTS = 9;

const WORKTREE = {
  baseRef: "main",
  baseRevision: "a".repeat(40),
  branch: "maia/one",
  setup: "none",
  state: "active",
} as const;
const EXECUTOR = { connectionId: "connection_codex", kind: "codex-cli" };

const homeSessions = [
  sessionRecord("session_open", {
    executor: EXECUTOR,
    latestTurnId: "turn_open",
    projectId: "project_one",
    worktree: WORKTREE,
  }),
  sessionRecord("session_reading", {
    executor: EXECUTOR,
    latestTurnId: "turn_reading",
    projectId: "project_one",
  }),
  ...["a", "b", "c"].map((id) =>
    sessionRecord(`session_${id}`, { projectId: "project_one" }),
  ),
];

const loadSessions = Array.from({ length: 106 }, (_, index) =>
  sessionRecord(`session_load_${String(index)}`, {
    projectId: "project_load",
    ...(index % 2 === 0 ? { executor: EXECUTOR, worktree: WORKTREE } : {}),
  }),
);

const HISTORY_LENGTH = 1234;

type Body = {
  readonly method: string;
  readonly parameters: Record<string, unknown>;
};

const recordOf = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null
    ? Object.fromEntries(Object.entries(value))
    : {};

const bodyOf = (sent: Sent): Body => {
  const payload: unknown = Reflect.get(
    new Object(JSON.parse(sent.body)),
    "payload",
  );
  return {
    method: String(Reflect.get(new Object(payload), "method")),
    parameters: recordOf(Reflect.get(new Object(payload), "parameters")),
  };
};

const notFound = (sent: Sent) =>
  failedWith(sent, { code: "resource_not_found", message: "Not here." }, 404);

const preconditionRefused = (sent: Sent, message: string) =>
  failedWith(sent, { code: "configuration_invalid", message }, 500);

const historyPage = (sent: Sent, parameters: Body["parameters"]) => {
  const offset = Number(parameters.offset ?? 0);
  const limit = Number(parameters.limit);
  const end = Math.min(HISTORY_LENGTH, offset + limit);
  return succeeded(sent, {
    executor: "codex-cli",
    messages: Array.from({ length: Math.max(0, end - offset) }, (_, at) => ({
      index: offset + at,
      role: "assistant",
      text: `Message ${String(offset + at)}`,
      truncated: false,
    })),
    method: "session.history.read",
    nativeId: "native_open",
    ...(end < HISTORY_LENGTH ? { nextOffset: end } : {}),
    offset,
  });
};

const CONNECTIONS = [
  connectionRecord("connection_claude", "claude"),
  connectionRecord("connection_codex", "codex", { executor: "codex-cli" }),
  gatewayRecord("connection_gateway", "gateway"),
];

const WORKTREES = new Set(
  [...homeSessions, ...loadSessions]
    .filter((session) => "worktree" in session)
    .map(({ id }) => id),
);

/** The seeded Node's answer to one operation. */
const answerOf = (sent: Sent, { method, parameters }: Body): Response => {
  switch (method) {
    case "project.list":
      return listed(sent, "project.list", [
        projectRecord("project_one", "Maia"),
        projectRecord("project_load", "Load fixture"),
      ]);
    case "session.list": {
      const sessions =
        parameters.projectId === "project_load" ? loadSessions : homeSessions;
      const from = Number(parameters.afterCursor ?? 0);
      const to = from + 100;
      return succeeded(sent, {
        items: sessions.slice(from, to),
        method: "session.list",
        ...(sessions.length > to ? { nextCursor: String(to) } : {}),
      });
    }
    case "session.history.read":
      return historyPage(sent, parameters);
    case "connection.list":
      return listed(sent, "connection.list", CONNECTIONS);
    case "connection.models.list":
      return parameters.connectionId === "connection_gateway"
        ? succeeded(sent, {
            connectionId: "connection_gateway",
            format: "openai",
            method: "connection.models.list",
            models: [{ id: "model-one" }],
            omitted: 0,
            truncated: false,
          })
        : preconditionRefused(
            sent,
            "A vendor account has no gateway model list; it uses the vendor's catalog.",
          );
    case "session.diff":
      return WORKTREES.has(String(parameters.sessionId))
        ? notFound(sent)
        : preconditionRefused(
            sent,
            "The Session has no worktree of its own; a coding Session has one.",
          );
    case "session.show": {
      const session = [...homeSessions, ...loadSessions].find(
        ({ id }) => id === parameters.sessionId,
      );
      return session === undefined
        ? notFound(sent)
        : succeeded(sent, { method: "session.show", session });
    }
    default:
      return notFound(sent);
  }
};

/** What one minute of a page sent: requests by operation, the most open at once, and the 429s. */
type Minute = {
  readonly busy: number;
  readonly byOperation: Readonly<Record<string, number>>;
  readonly mostOpen: number;
  readonly total: number;
};

/** The seeded Node behind a fetch that counts, holds each answer until `answerHeld`, and admits nine at once. */
const seededNode = () => {
  const byOperation = new Map<string, number>();
  const held: (() => void)[] = [];
  let arrived = 0;
  let open = 0;
  let mostOpen = 0;
  let busy = 0;
  const page = fakePage(() => new Response());
  const fetch: typeof globalThis.fetch = async (input, init = {}) => {
    const sent: Sent = {
      body:
        typeof init.body === "string"
          ? init.body
          : new TextDecoder().decode(init.body as Uint8Array),
      headers: new Headers(init.headers),
      method: String(init.method),
      path: new URL(String(input)).pathname,
    };
    const body = bodyOf(sent);
    arrived += 1;
    byOperation.set(body.method, (byOperation.get(body.method) ?? 0) + 1);
    open += 1;
    mostOpen = Math.max(mostOpen, open);
    try {
      if (open > NODE_SLOTS) {
        busy += 1;
        return Response.json(
          {
            kind: "response",
            messageId: "response_busy",
            payload: {
              error: {
                code: "saturated",
                message: "The Node API ordinary operation limit was reached.",
                retryable: true,
                saturation: "admission",
              },
              ok: false,
            },
            protocolVersion: JSON.parse(sent.body).protocolVersion,
          },
          { status: 429 },
        );
      }
      await new Promise<void>((resolve) => {
        held.push(resolve);
      });
      return answerOf(sent, body);
    } finally {
      open -= 1;
    }
  };
  const base = makeConnection({ ...page.platform, fetch });
  const transport = createBrowserTransport({
    fetch,
    origin: page.platform.location.origin,
  });
  /** The page's connection, with its read gate on the test clock, so an answer lives as long as it would. */
  const connectionOn = (clock: Clock.Clock): ConnectionService => {
    const gate = makeReadGate(transport, undefined, clock);
    return {
      ...base,
      forgetReads: gate.forget,
      reads: createLocalNodeClient(gate.transport),
    };
  };
  const minute = (): Minute => ({
    busy,
    byOperation: Object.fromEntries(
      [...byOperation].toSorted(([left], [right]) => left.localeCompare(right)),
    ),
    mostOpen,
    total: [...byOperation.values()].reduce((sum, count) => sum + count, 0),
  });
  /** Answers every held request; gives the count it answered. */
  const answerHeld = () =>
    held.splice(0).map((answer) => {
      answer();
      return answer;
    }).length;
  return { answerHeld, arrived: () => arrived, connectionOn, minute };
};

type SeededNode = ReturnType<typeof seededNode>;

/** The rounds without a request or an answer that show the page waits on its clock. */
/** A hidden Session page's one read pass: each of its sources reads once, through the read gate, and then waits until the page shows. The transcript's approval history (`approval.list`) is one of them. */
const HIDDEN_FIRST_PASS = 38;

const QUIET_ROUNDS = 3;

/** The most rounds one moment may take: a page that keeps sending at one moment fails the run. */
const MOST_ROUNDS = 500;

/**
 * Lets the page run until it waits on its clock: each round yields to the
 * page, then answers what it holds; the moment ends after `QUIET_ROUNDS`
 * rounds that saw no request arrive and held no answer.
 */
/** Where a moment stands: the requests seen so far, the quiet rounds in a row, and the rounds in all. */
type Moment = {
  readonly quiet: number;
  readonly round: number;
  readonly seen: number;
};

/** A moment before its first round. */
const BEGUN: Moment = { quiet: 0, round: 0, seen: -1 };

const settle = (
  node: SeededNode,
  { quiet, round, seen }: Moment = BEGUN,
): Effect.Effect<void> =>
  Effect.yieldNow.pipe(
    Effect.flatMap(() => {
      if (round > MOST_ROUNDS)
        return Effect.die(new Error("The page never stopped sending."));
      const answered = node.answerHeld();
      const now = node.arrived();
      const next = { round: round + 1, seen: now };
      if (answered > 0 || now !== seen)
        return settle(node, { ...next, quiet: 0 });
      return quiet >= QUIET_ROUNDS
        ? Effect.void
        : settle(node, { ...next, quiet: quiet + 1 });
    }),
  );

/** One live source a page mounts: its read and the wait after each answer. */
type Source = {
  readonly every?: Duration.Input;
  readonly read: Effect.Effect<unknown, unknown, Connection>;
};

/** A put that keeps nothing: the harness counts requests, not what a view shows. */
const dropped = (): undefined => undefined;

/** Runs a page's sources for `seconds` of test-clock time and gives what the Node saw. */
const runPage = async (sources: readonly Source[], seconds = 60) => {
  const node = seededNode();
  await Effect.runPromise(
    Effect.gen(function* () {
      const connection = node.connectionOn(yield* Clock.Clock);
      const fibers = yield* Effect.forEach(
        sources,
        ({ every, read }) =>
          Effect.forkChild(
            readsOf(
              stepOf(read, dropped),
              every === undefined ? {} : { every },
            ).pipe(Effect.provideService(Connection, connection)),
          ),
        // In order, on this fiber: a fork from a concurrent element would end with it.
        { concurrency: 1 },
      );
      yield* settle(node);
      yield* Effect.forEach(
        Array.from({ length: seconds }),
        () => TestClock.adjust("1 second").pipe(Effect.andThen(settle(node))),
        { discard: true },
      );
      yield* Fiber.interruptAll(fibers);
    }).pipe(Effect.provide(TestClock.layer())),
  );
  return node.minute();
};

/** The sources every signed-in page mounts: the snapshot (10 s) and the picker's offer (60 s). */
const everyPage = (): readonly Source[] => [
  { every: "10 seconds", read: readSnapshot(makeReadCache()) },
  makePickerSource(),
];

const WAITING = ["approval_one", "approval_two", "approval_three"];

const PAGES = {
  ["Inbox"]: (): readonly Source[] => [
    ...everyPage(),
    { every: "5 seconds", read: readRequests(WAITING) },
  ],
  ["Load Project (106 Sessions)"]: (): readonly Source[] => [
    ...everyPage(),
    {
      every: "30 seconds",
      read: readRowPullRequests(
        loadSessions
          .slice(0, 100)
          .filter(({ id }) => WORKTREES.has(id))
          .map(({ id }) => id),
      ),
    },
  ],
  ["Session"]: (): readonly Source[] => {
    const cache = makeReadCache();
    return [
      { every: "10 seconds", read: readSnapshot(cache) },
      makePickerSource(),
      {
        every: "3 seconds",
        read: readTranscript("session_open", true, cache.histories),
      },
      {
        every: "10 seconds",
        read: readChangedFiles(["session_open"], makeReadingSessions()),
      },
      {
        every: "10 seconds",
        read: readSessionReview("session_open", makeReadingSessions()),
      },
    ];
  },
  ["Session without a worktree"]: (): readonly Source[] => [
    ...everyPage(),
    {
      every: "10 seconds",
      read: readChangedFiles(["session_reading"], makeReadingSessions()),
    },
    {
      every: "10 seconds",
      read: readSessionReview("session_reading", makeReadingSessions()),
    },
  ],
  ["Settings"]: (): readonly Source[] => [
    ...everyPage(),
    { every: "30 seconds", read: readSettings },
  ],
  ["Workspace home"]: everyPage,
} as const;

/**
 * The most requests a page may send the Node in a minute while it shows (the
 * page budget): what the page sends on 27 Nov with about 10 % headroom.
 * The snapshot's fan-out makes up most of it (one read per Project per list,
 * every 10 s, the Routines' too since each Project's count is exact) until
 * the Node pushes changes (G01); Load Project adds one `pr.status` per row
 * with a branch, every 30 s (150 of its 259; latency-gaps L3). On 6 Dec the
 * snapshot's MCP server list (`mcp.servers.list`) added one read a pass,
 * 6 a minute, to every page's budget. On 7 Dec the transcript's approval
 * history (`approval.list`, read with each transcript read) added about 10
 * a minute to a Session page's.
 */
const BUDGET_PER_MINUTE: Readonly<Record<keyof typeof PAGES, number>> = {
  ["Inbox"]: 171,
  ["Load Project (106 Sessions)"]: 291,
  ["Session"]: 232,
  ["Session without a worktree"]: 136,
  ["Settings"]: 151,
  ["Workspace home"]: 131,
};

const pageNames = Object.keys(PAGES) as (keyof typeof PAGES)[];

describe(
  "the load a signed-in page puts on the Node",
  { timeout: 60_000 },
  () => {
    it("stays within each page's budget, never more than the Node admits at once, and never meets a 429", async () => {
      const measured: Readonly<Record<string, Minute>> = Object.fromEntries(
        await Effect.runPromise(
          Effect.forEach(
            pageNames,
            (name) =>
              Effect.promise(() => runPage(PAGES[name]())).pipe(
                Effect.map((minute) => [name, minute] as const),
              ),
            // One page at a time: each has its own fake Node and clock.
            { concurrency: 1 },
          ),
        ),
      );
      const out = process.env.LOAD_OUT;
      if (out !== undefined)
        writeFileSync(out, JSON.stringify(measured, undefined, 2));
      pageNames.forEach((name) => {
        const minute = measured[name];
        expect(minute?.total, name).toBeLessThanOrEqual(
          BUDGET_PER_MINUTE[name],
        );
        // Far under budget means the harness stopped counting, not a faster page: lower the budget then.
        expect(minute?.total, name).toBeGreaterThan(
          BUDGET_PER_MINUTE[name] / 2,
        );
        expect(minute?.mostOpen, name).toBeLessThanOrEqual(NODE_SLOTS);
        expect(minute?.busy, name).toBe(0);
      });
    });

    it("asks each account's model list once per page, and no diff of a Session without a worktree", async () => {
      const session = await runPage(PAGES["Session without a worktree"]());
      // The gateway, Claude Code and Codex accounts, once each: a later read of the picker's offer (60 s) keeps them.
      expect(session.byOperation["connection.models.list"]).toBe(3);
      // The review and the chat read the record first and never ask for its diff.
      expect(session.byOperation["session.diff"] ?? 0).toBe(0);
    });

    it("makes one read pass while the tab is hidden, then nothing until it shows", async () => {
      const hidden = Object.assign(new EventTarget(), {
        visibilityState: "hidden",
      });
      Reflect.set(globalThis, "document", hidden);
      try {
        const minute = await runPage(PAGES.Session());
        expect(minute.total).toBe(HIDDEN_FIRST_PASS);
      } finally {
        Reflect.deleteProperty(globalThis, "document");
      }
    });
  },
);
