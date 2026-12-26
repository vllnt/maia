import type { DatabaseSync } from "node:sqlite";

import {
  MAX_SESSION_SEARCH_SNIPPET_LENGTH,
  type SessionSearchParameters,
  type SessionSearchResult,
  sessionSearchResultSchema,
} from "@maiaos/protocol";
import { Option } from "effect";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  makeSessionTestDatabase,
  seedSessionTestWorkspace,
} from "../../../testing/database/index.js";
import { createSession } from "../index.js";
import { sessionCreateRequestDigest } from "../record/index.js";

import { searchSessions } from "./search.js";

const actorId = "actor_local_user";
const sqlNull = Option.getOrNull(Option.none());
/** Minutes after the first test instant, as an ISO time. */
const at = (minutes: number): string =>
  new Date(Date.UTC(2026, 11, 4, 10, minutes)).toISOString();

const makeSession = (
  database: DatabaseSync,
  input: {
    readonly id: string;
    readonly minutes: number;
    readonly title?: string;
    readonly workspaceId?: string;
  },
): string => {
  const parameters = {
    commandId: `command_${input.id}`,
    expectedRevision: "0",
    workspaceId: input.workspaceId ?? "workspace_01",
    ...(input.title === undefined ? {} : { title: input.title }),
  } as const;
  return createSession(
    database,
    {
      actorId,
      parameters,
      requestDigest: sessionCreateRequestDigest(parameters),
    },
    at(input.minutes),
  ).session.id;
};

type TurnInput = {
  readonly id: string;
  readonly input: string;
  readonly minutes: number;
  readonly response?: string;
};

/** A completed turn when it has a response, a queued one when it has none. */
const addTurn = (
  database: DatabaseSync,
  sessionId: string,
  turn: TurnInput,
): void => {
  const completed = turn.response !== undefined;
  database
    .prepare(
      `INSERT INTO command_receipts(command_id, receipt_id, method, request_digest, result_json, event_cursor, created_at, actor_id, target_type, target_id)
       VALUES (?, ?, 'test.command', 'digest', '{}', 0, ?, ?, 'session', ?)`,
    )
    .run(
      `command_${turn.id}`,
      `receipt_${turn.id}`,
      at(turn.minutes),
      actorId,
      sessionId,
    );
  database
    .prepare(
      `INSERT INTO session_turns(turn_id, session_id, command_id, state, input_text, runtime_turn_id, response_text, revision, session_revision, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 1, 1, ?, ?)`,
    )
    .run(
      turn.id,
      sessionId,
      `command_${turn.id}`,
      completed ? "completed" : "queued",
      turn.input,
      completed ? `runtime_${turn.id}` : sqlNull,
      turn.response ?? sqlNull,
      at(turn.minutes),
      at(turn.minutes),
    );
};

const idsOf = (result: SessionSearchResult) =>
  result.items.map((hit) =>
    hit.field === "title" ? hit.sessionId : `${hit.sessionId}/${hit.turnId}`,
  );

/** Every page of a query, each fetched with the cursor the one before it returned. */
const pagesOf = (
  search: (parameters: SessionSearchParameters) => SessionSearchResult,
  parameters: SessionSearchParameters,
): readonly SessionSearchResult[] => {
  const page = search(parameters);
  return page.nextCursor === undefined
    ? [page]
    : [
        page,
        ...pagesOf(search, { ...parameters, afterCursor: page.nextCursor }),
      ];
};

/** FTS5 compares each index with the table it indexes, and throws when they differ. */
const checkIndexes = (database: DatabaseSync): void => {
  database.exec(
    "INSERT INTO session_title_index(session_title_index, rank) VALUES('integrity-check', 1)",
  );
  database.exec(
    "INSERT INTO session_turn_index(session_turn_index, rank) VALUES('integrity-check', 1)",
  );
};

describe("Session search", () => {
  let database: DatabaseSync;
  let ids: Readonly<Record<string, string>>;
  const idOf = (name: string): string => ids[name] ?? "";
  const search = (parameters: SessionSearchParameters): SessionSearchResult =>
    searchSessions(database, parameters);

  beforeEach(() => {
    database = makeSessionTestDatabase();
    seedSessionTestWorkspace(database, {
      projectId: "project_02",
      revision: 1n,
      workspaceId: "workspace_02",
    });
    ids = {
      deploy: makeSession(database, {
        id: "deploy",
        minutes: 1,
        title: "Deploy the node",
      }),
      fix: makeSession(database, {
        id: "fix",
        minutes: 2,
        title: "Fix the build",
      }),
      other: makeSession(database, {
        id: "other",
        minutes: 3,
        title: "Deploy runbook",
        workspaceId: "workspace_02",
      }),
      ...Object.fromEntries(
        ["alpha", "beta", "gamma", "delta", "kappa", "sigma"].map(
          (word, index) => [
            word,
            makeSession(database, {
              id: word,
              minutes: 10 + index,
              title: `Notes about ${word} things`,
            }),
          ],
        ),
      ),
      untitled: makeSession(database, { id: "untitled", minutes: 20 }),
    };
    addTurn(database, idOf("fix"), {
      id: "turn_fix_1",
      input: "please run the staging rollout",
      minutes: 4,
      response: "The rollout finished and the deploy passed.",
    });
    addTurn(database, idOf("other"), {
      id: "turn_other_1",
      input: "rollout checklist for the second project",
      minutes: 5,
      response: "Done.",
    });
  });

  afterEach(() => {
    database.close();
  });

  it("finds a Session by a word of its title, with the title as the snippet and the match as a range", () => {
    const result = search({ query: "node" });
    expect(result.items).toEqual([
      {
        at: at(1),
        field: "title",
        projectId: "project_01",
        sessionId: idOf("deploy"),
        snippet: { ranges: [{ end: 15, start: 11 }], text: "Deploy the node" },
        title: "Deploy the node",
      },
    ]);
    expect(result.nextCursor).toBeUndefined();
    expect(sessionSearchResultSchema.parse(result)).toEqual(result);
  });

  it("finds a Session by the words a person sent, and says who sent them", () => {
    const [hit, ...rest] = search({ query: "staging" }).items;
    expect(rest).toEqual([]);
    expect(hit).toMatchObject({
      at: at(4),
      field: "message",
      projectId: "project_01",
      role: "user",
      sessionId: idOf("fix"),
      title: "Fix the build",
      turnId: "turn_fix_1",
    });
    expect(hit?.snippet.text).toBe("please run the staging rollout");
    expect(
      hit?.snippet.ranges.map(({ end, start }) =>
        hit.snippet.text.slice(start, end),
      ),
    ).toEqual(["staging"]);
  });

  it("finds a Session by the words an agent answered, and says so", () => {
    const [hit] = search({ query: "finished" }).items;
    expect(hit).toMatchObject({
      field: "message",
      role: "assistant",
      sessionId: idOf("fix"),
      turnId: "turn_fix_1",
    });
    expect(hit?.snippet.text).toBe(
      "The rollout finished and the deploy passed.",
    );
  });

  it("gives each title hit the snippet of its own title when several match", () => {
    const hits = search({ query: "notes" }).items;
    expect(hits).toHaveLength(6);
    expect(hits.map((hit) => hit.snippet.text)).toEqual(
      hits.map((hit) => hit.title),
    );
  });

  it("gives each message hit the snippet of its own turn when several match", () => {
    addTurn(database, idOf("alpha"), {
      id: "turn_alpha_1",
      input: "hello one",
      minutes: 30,
    });
    addTurn(database, idOf("beta"), {
      id: "turn_beta_1",
      input: "hello two",
      minutes: 31,
    });
    expect(
      search({ query: "hello" }).items.map((hit) => [
        hit.sessionId,
        hit.snippet.text,
      ]),
    ).toEqual([
      [idOf("beta"), "hello two"],
      [idOf("alpha"), "hello one"],
    ]);
  });

  it("answers one hit for a turn that matches in both what was sent and what was answered", () => {
    const hits = search({ query: "rollout" }).items.filter(
      (hit) => hit.field === "message" && hit.sessionId === idOf("fix"),
    );
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({ role: "user" });
  });

  it("answers no hit, and no cursor, for words nothing holds", () => {
    expect(search({ query: "zebra" })).toEqual({
      items: [],
      method: "session.search",
    });
  });

  it("lists title hits before message hits, then the better match, then the newer one", () => {
    // The shorter title is the closer match to the word.
    expect(idsOf(search({ query: "deploy" }))).toEqual([
      idOf("other"),
      idOf("deploy"),
      `${idOf("fix")}/turn_fix_1`,
    ]);
    const same = ["one", "two", "three"].map((name, index) =>
      makeSession(database, {
        id: `same_${name}`,
        minutes: 30 + index,
        title: "Quarterly planning",
      }),
    );
    expect(idsOf(search({ query: "planning" }))).toEqual([
      same[2],
      same[1],
      same[0],
    ]);
    const short = makeSession(database, {
      id: "short",
      minutes: 1,
      title: "Planning",
    });
    expect(idsOf(search({ query: "planning" })).at(0)).toBe(short);
  });

  it("matches the last word as a prefix and every other word as a whole word", () => {
    expect(idsOf(search({ query: "deplo" }))).toContain(idOf("deploy"));
    expect(idsOf(search({ query: "the dep" }))).toEqual([
      idOf("deploy"),
      `${idOf("fix")}/turn_fix_1`,
    ]);
    expect(idsOf(search({ query: "depl the" }))).toEqual([]);
  });

  it("needs every word, in the title or in the same turn", () => {
    expect(idsOf(search({ query: "deploy node" }))).toEqual([idOf("deploy")]);
    expect(idsOf(search({ query: "staging deploy" }))).toEqual([
      `${idOf("fix")}/turn_fix_1`,
    ]);
    expect(idsOf(search({ query: "deploy zebra" }))).toEqual([]);
  });

  it("ignores case and accents", () => {
    makeSession(database, {
      id: "accent",
      minutes: 40,
      title: "Résumé review",
    });
    expect(search({ query: "RESUME" }).items).toHaveLength(1);
    expect(search({ query: "résumé" }).items).toHaveLength(1);
  });

  it("reads quotes, operators, wildcards and punctuation as text, never as syntax", () => {
    addTurn(database, idOf("alpha"), {
      id: "turn_alpha_1",
      input: "fish or chips, near the sea",
      minutes: 41,
      response: "Maybe tomorrow.",
    });
    addTurn(database, idOf("alpha"), {
      id: "turn_alpha_2",
      input: "fish only",
      minutes: 42,
      response: "Fine.",
    });
    expect(idsOf(search({ query: "fish OR chips" }))).toEqual([
      `${idOf("alpha")}/turn_alpha_1`,
    ]);
    expect(idsOf(search({ query: "fish NOT chips" }))).toEqual([]);
    expect(idsOf(search({ query: "NEAR(fish sea)" }))).toEqual([]);
    expect(idsOf(search({ query: "fish*" }))).toEqual([
      `${idOf("alpha")}/turn_alpha_2`,
      `${idOf("alpha")}/turn_alpha_1`,
    ]);
    [
      '"',
      '""',
      "'",
      "\\",
      "(",
      "NEAR(",
      "OR",
      "AND NOT",
      "title:deploy",
      "{input_text}: fish",
      "^fish",
      "*",
      "-fish",
      "x'; DROP TABLE sessions; --",
      "a:b:c",
    ].forEach((query) => {
      expect(() => search({ query }), query).not.toThrow();
    });
    expect(search({ query: '" * ( )' }).items).toEqual([]);
    expect(
      database.prepare("SELECT count(*) AS n FROM sessions").get(),
    ).toEqual({ n: 10 });
  });

  it("returns only the Sessions of the Project it is narrowed to", () => {
    expect(idsOf(search({ query: "deploy" }))).toEqual([
      idOf("other"),
      idOf("deploy"),
      `${idOf("fix")}/turn_fix_1`,
    ]);
    expect(idsOf(search({ projectId: "project_02", query: "deploy" }))).toEqual(
      [idOf("other")],
    );
    expect(
      idsOf(search({ projectId: "project_02", query: "staging" })),
    ).toEqual([]);
    expect(
      idsOf(search({ projectId: "project_01", query: "checklist" })),
    ).toEqual([]);
    expect(
      idsOf(search({ projectId: "project_unknown", query: "deploy" })),
    ).toEqual([]);
  });

  it("pages through every hit once, in the order a single page gives", () => {
    const planned = Array.from({ length: 7 }, (_, index) =>
      makeSession(database, {
        id: `plan_${String(index)}`,
        minutes: 50 + index,
        title: "Release plan",
      }),
    );
    ["one", "two", "three"].forEach((name, index) => {
      addTurn(database, planned[index] ?? "", {
        id: `turn_plan_${name}`,
        input: "Release plan notes",
        minutes: 60 + index,
        response: "Noted.",
      });
    });
    const whole = search({ limit: 50, query: "release plan" });
    expect(whole.items).toHaveLength(10);
    expect(whole.nextCursor).toBeUndefined();
    const pages = pagesOf(search, { limit: 3, query: "release plan" });
    expect(pages.every(({ items }) => items.length <= 3)).toBe(true);
    const paged = pages.flatMap(idsOf);
    expect(pages).toHaveLength(4);
    expect(paged).toEqual(idsOf(whole));
    expect(new Set(paged).size).toBe(paged.length);
  });

  it("refuses a cursor it did not issue", () => {
    ["AAAA", "e30", "W10", "bm90LWEtY3Vyc29y"].forEach((afterCursor) => {
      expect(() => search({ afterCursor, query: "deploy" })).toThrow(
        expect.objectContaining({ code: "frame_invalid" }) as Error,
      );
    });
  });

  it("keeps the index in step as titles and turns change and go", () => {
    database
      .prepare("UPDATE sessions SET title = ? WHERE session_id = ?")
      .run("Ship the docs", idOf("fix"));
    expect(idsOf(search({ query: "build" }))).toEqual([]);
    expect(idsOf(search({ query: "docs" }))).toEqual([idOf("fix")]);
    database
      .prepare("UPDATE sessions SET title = ? WHERE session_id = ?")
      .run("Gave it a title", idOf("untitled"));
    expect(idsOf(search({ query: "gave" }))).toEqual([idOf("untitled")]);
    database
      .prepare("UPDATE sessions SET updated_at = ? WHERE session_id = ?")
      .run(at(99), idOf("untitled"));
    expect(idsOf(search({ query: "gave" }))).toEqual([idOf("untitled")]);
    database
      .prepare("UPDATE session_turns SET input_text = ? WHERE turn_id = ?")
      .run("please run the production rollout", "turn_fix_1");
    expect(idsOf(search({ query: "staging" }))).toEqual([]);
    expect(idsOf(search({ query: "production" }))).toEqual([
      `${idOf("fix")}/turn_fix_1`,
    ]);
    database
      .prepare("DELETE FROM session_turns WHERE turn_id = ?")
      .run("turn_fix_1");
    expect(idsOf(search({ query: "production" }))).toEqual([]);
    expect(idsOf(search({ query: "finished" }))).toEqual([]);
    // Nothing deletes a Session today; the index still has to follow a delete.
    database.exec("PRAGMA foreign_keys = OFF");
    database
      .prepare("DELETE FROM sessions WHERE session_id = ?")
      .run(idOf("untitled"));
    expect(idsOf(search({ query: "gave" }))).toEqual([]);
    checkIndexes(database);
  });

  it("keeps a turn's hit with the turn when the queue puts it first", () => {
    const session = idOf("sigma");
    ["alpha", "beta", "gamma"].forEach((name, index) => {
      addTurn(database, session, {
        id: `turn_queue_${name}`,
        input: `${name} queued task`,
        minutes: 70 + index,
      });
    });
    const place = database.prepare(
      "UPDATE session_turns SET sequence = ? WHERE sequence = ?",
    );
    const sequenceOf = (turnId: string) =>
      (
        database
          .prepare("SELECT sequence FROM session_turns WHERE turn_id = ?")
          .get(turnId) as { sequence: number }
      ).sequence;
    const [first, second, third] = ["alpha", "beta", "gamma"].map((name) =>
      sequenceOf(`turn_queue_${name}`),
    ) as [number, number, number];
    // The same three steps the queue takes to put a turn first.
    place.run(-third, third);
    place.run(third, second);
    place.run(second, first);
    place.run(first, -third);
    expect(sequenceOf("turn_queue_gamma")).toBe(first);
    ["alpha", "beta", "gamma"].forEach((name) => {
      expect(idsOf(search({ query: `${name} queued` }))).toEqual([
        `${session}/turn_queue_${name}`,
      ]);
    });
    checkIndexes(database);
  });

  it("answers a snippet within its bound, with ranges inside it, for a long turn", () => {
    const filler = "lorem ipsum dolor sit amet ".repeat(300);
    addTurn(database, idOf("kappa"), {
      id: "turn_kappa_long",
      input: `${filler}needle ${filler}`,
      minutes: 80,
      response: "Done.",
    });
    const [hit] = search({ query: "needle" }).items;
    expect(hit?.field).toBe("message");
    expect(hit?.snippet.text.length).toBeLessThanOrEqual(
      MAX_SESSION_SEARCH_SNIPPET_LENGTH,
    );
    expect(hit?.snippet.text).toContain("needle");
    expect(
      hit?.snippet.ranges.map(({ end, start }) =>
        hit.snippet.text.slice(start, end),
      ),
    ).toEqual(["needle"]);
  });

  it("answers at most the limit it was given", () => {
    expect(search({ limit: 1, query: "deploy" }).items).toHaveLength(1);
    expect(search({ limit: 1, query: "deploy" }).nextCursor).toBeDefined();
  });
});
