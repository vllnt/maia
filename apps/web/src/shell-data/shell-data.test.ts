import { writeFileSync } from "node:fs";

import { createLocalNodeClient } from "@maiaos/sdk";
import { createBrowserTransport } from "@maiaos/sdk/browser";
import { Clock, Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect, it } from "vitest";

import {
  Connection,
  type ConnectionService,
  makeConnection,
  makeReadGate,
} from "../connection";
import { readsOf, stepOf } from "../host";
import {
  fakePage,
  listed,
  projectRecord,
  type Sent,
  succeeded,
} from "../testing/fake-page";

import {
  type Body,
  bodyOf,
  BUDGET_PER_MINUTE,
  CONNECTIONS,
  dropped,
  historyPage,
  homeSessions,
  loadSessions,
  NODE_SLOTS,
  notFound,
  pageNames,
  PAGES,
  preconditionRefused,
  type Source,
  WORKTREES,
} from "./testing/load-fixture";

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
