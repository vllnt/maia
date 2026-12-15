import assert from "node:assert/strict";
import test from "node:test";

import type { RemoteNodeRecord } from "@maiaos/sdk";
import * as Effect from "effect/Effect";

import {
  type CliDependencyResolver,
  type CliIo,
  makeCli,
} from "../../index.js";
import { makeTestCli, testEnvironment } from "../../testing/cli.js";
import {
  absentNodeConnector,
  exactReference,
  NO_REMOTE_NODES,
  type ScriptedAnswer,
  scriptedCall,
  scriptedConnection,
  scriptedConnector,
  scriptedDependencies,
  scriptedSessionNavigation,
  scriptedTransport,
} from "../../testing/scripted-node.js";

const AT = "2026-12-04T10:00:00.000Z";

const field = (value: unknown, name: string): unknown =>
  Reflect.get(new Object(value), name);

const TITLE_HIT = {
  at: AT,
  field: "title",
  projectId: "project_1",
  sessionId: "session_1",
  snippet: { ranges: [{ end: 6, start: 0 }], text: "Deploy the node" },
  title: "Deploy the node",
} as const;

const MESSAGE_HIT = {
  at: AT,
  field: "message",
  projectId: "project_1",
  role: "assistant",
  sessionId: "session_2",
  snippet: {
    ranges: [{ end: 14, start: 4 }],
    text: "The rollout finished and the deploy passed.",
  },
  turnId: "turn_9",
} as const;

const RESULT = {
  items: [TITLE_HIT, MESSAGE_HIT],
  method: "session.search",
  nextCursor: "cursor_next-1",
} as const;

type Script = { readonly answer?: ScriptedAnswer };

const run = async (argv: readonly string[], script: Script = {}) => {
  const seen: (readonly [string, unknown])[] = [];
  const stdout: string[] = [];
  const stderr: string[] = [];
  const answer = (payload: unknown): ScriptedAnswer => {
    const exact = exactReference(payload);
    if (exact !== undefined) return exact;
    seen.push([String(field(payload, "method")), field(payload, "parameters")]);
    return script.answer ?? { ok: true, result: RESULT };
  };
  const code = await makeTestCli(
    scriptedDependencies(
      scriptedConnector(scriptedConnection(scriptedTransport(answer))),
      { ...NO_REMOTE_NODES, call: scriptedCall(answer) },
    ),
  )(argv, "0.0.0", {
    stderr: (text) => stderr.push(text),
    stdout: (text) => stdout.push(text),
  });
  return { code, seen, stderr: stderr.join(""), stdout: stdout.join("") };
};

void test("session search sends the words as one query and prints the page as JSON", async () => {
  const shown = await run(["--json", "session", "search", "deploy", "node"]);
  assert.equal(shown.code, 0, shown.stderr);
  assert.deepEqual(shown.seen, [["session.search", { query: "deploy node" }]]);
  assert.deepEqual(JSON.parse(shown.stdout), {
    ok: true,
    result: { command: "session.search", result: RESULT },
  });
});

void test("session search passes the Project, limit and cursor it is given, and leaves the page size to the Node otherwise", async () => {
  const bare = await run(["session", "search", "rollout"]);
  assert.deepEqual(bare.seen, [["session.search", { query: "rollout" }]]);
  const paged = await run([
    "session",
    "search",
    "rollout",
    "--project",
    "project_1",
    "--limit",
    "5",
    "--after",
    "cursor_next-1",
  ]);
  assert.equal(paged.code, 0, paged.stderr);
  assert.deepEqual(paged.seen, [
    [
      "session.search",
      {
        afterCursor: "cursor_next-1",
        limit: 5,
        projectId: "project_1",
        query: "rollout",
      },
    ],
  ]);
});

void test("session search prints one hit per line, with where it matched, then how to read the next page", async () => {
  const shown = await run(["session", "search", "deploy"]);
  assert.equal(shown.code, 0, shown.stderr);
  assert.deepEqual(shown.stdout.split("\n"), [
    "session_1\ttitle\tDeploy the node",
    "session_2\tassistant\tThe rollout finished and the deploy passed.",
    "More: maia session search deploy --after cursor_next-1",
    "",
  ]);
});

void test("session search says when nothing matches and prints no next page", async () => {
  const none = await run(["session", "search", "zzz"], {
    answer: { ok: true, result: { items: [], method: "session.search" } },
  });
  assert.equal(none.code, 0, none.stderr);
  assert.equal(none.stdout, "No Session matches.\n");
});

void test("session search refuses a missing query and a limit outside 1 to 50 before it reaches the Node", async () => {
  const refused = await Promise.all(
    [
      ["session", "search"],
      ["session", "search", "   "],
      ["session", "search", "node", "--limit", "0"],
      ["session", "search", "node", "--limit", "51"],
      ["session", "search", "node", "--limit", "ten"],
    ].map((argv) => run(argv)),
  );
  assert.deepEqual(
    refused.map(({ code, seen }) => [code, seen.length]),
    refused.map(() => [64, 0]),
  );
  assert.match(refused[0]?.stderr ?? "", /Name what to search for/u);
  assert.match(refused[3]?.stderr ?? "", /1 to 50/u);
});

void test("session search reports a refusal of the Node, a Session credential's included, with the Node's code", async () => {
  const refused = await run(["--json", "session", "search", "node"], {
    answer: {
      error: {
        code: "role_denied",
        message: "This role may not search Sessions.",
        retryable: false,
      },
      ok: false,
    },
  });
  assert.equal(refused.code, 77);
  assert.equal(refused.stdout, "");
  assert.equal(
    field(field(JSON.parse(refused.stderr), "error"), "code"),
    "role_denied",
  );
});

const remoteRecord = (name: string): RemoteNodeRecord => ({
  createdAt: AT,
  executors: [],
  host: `ubuntu@${name}.example.com`,
  launcherPath: "/home/u/.maia/profiles/default/bridge",
  maiaVersion: "0.1.0-nightly.20261023.1",
  name,
  profile: "default",
  releaseId: "0.1.0-nightly.20261023.1-abcdefabcdef",
  revision: "1",
  root: "/home/u/.maia",
  schemaVersion: "maia.remote-node/v1",
  state: "ready",
  unitName: "maia-node-default.service",
  updatedAt: AT,
});

/** This machine's Node (`local`) and the Nodes it registered, each answering `session.search` with its own page. */
const fleetRun = async (
  pages: Readonly<Record<string, ScriptedAnswer>>,
  argv: readonly string[],
) => {
  const seen: string[] = [];
  const answerOn =
    (node: string) =>
    (payload: unknown): ScriptedAnswer => {
      const exact = exactReference(payload);
      if (exact !== undefined) return exact;
      seen.push(`${node} ${String(field(payload, "method"))}`);
      return pages[node] ?? { ok: true, result: RESULT };
    };
  const resolver: CliDependencyResolver = (profile, remote) =>
    scriptedDependencies(absentNodeConnector, {
      ...scriptedSessionNavigation(answerOn(remote?.name ?? "local")),
      listRemoteNodes: () =>
        Effect.succeed({
          ok: true as const,
          value: {
            method: "node.remote.list" as const,
            nodes: Object.keys(pages)
              .filter((name) => name !== "local")
              .map(remoteRecord),
          },
        }),
    })(profile, remote);
  const stdout: string[] = [];
  const stderr: string[] = [];
  const io: CliIo = {
    stderr: (text) => stderr.push(text),
    stdout: (text) => stdout.push(text),
  };
  const code = await Effect.runPromise(
    makeCli(resolver)(argv, "0.0.0", io).pipe(
      Effect.provide(testEnvironment([])),
    ),
  );
  return {
    code,
    seen: seen.toSorted(),
    stderr: stderr.join(""),
    stdout: stdout.join(""),
  };
};

const hitsOn = (sessionId: string, text: string): ScriptedAnswer => ({
  ok: true,
  result: {
    items: [{ ...MESSAGE_HIT, sessionId, snippet: { ranges: [], text } }],
    method: "session.search",
  },
});

const ZEBRA = {
  local: hitsOn("session_a", "the codeword is zebra-alpha"),
  "node-b": hitsOn("session_b", "the codeword is zebra-gamma"),
} as const;

void test("session search asks every registered Node and names the Node of each hit and every Node searched", async () => {
  const json = await fleetRun(ZEBRA, ["--json", "session", "search", "zebra"]);
  assert.equal(json.code, 0, json.stderr);
  assert.deepEqual(json.seen, [
    "local session.search",
    "node-b session.search",
  ]);
  const { result } = field(JSON.parse(json.stdout), "result") as {
    readonly result: {
      readonly items: readonly { node: string; sessionId: string }[];
      readonly nodes: readonly { node: string; reachability: string }[];
    };
  };
  assert.deepEqual(
    result.items.map(({ node, sessionId }) => [node, sessionId]),
    [
      ["local", "session_a"],
      ["node-b", "session_b"],
    ],
  );
  assert.deepEqual(
    result.nodes.map(({ node, reachability }) => [node, reachability]),
    [
      ["local", "reachable"],
      ["node-b", "reachable"],
    ],
  );
  const text = await fleetRun(ZEBRA, ["session", "search", "zebra"]);
  assert.equal(text.code, 0, text.stderr);
  assert.deepEqual(text.stdout.split("\n"), [
    "NODE    SESSION    MATCH      SNIPPET",
    "local   session_a  assistant  the codeword is zebra-alpha",
    "node-b  session_b  assistant  the codeword is zebra-gamma",
    "searched: local, node-b",
    "",
  ]);
});

void test("session search names a Node that did not answer, still prints the others' hits and fails", async () => {
  const down = await fleetRun(
    {
      ...ZEBRA,
      "node-c": {
        error: {
          code: "node_unavailable",
          message: "Node node-c is unreachable.",
          retryable: true,
        },
        ok: false,
      },
    },
    ["session", "search", "zebra"],
  );
  assert.notEqual(down.code, 0);
  assert.deepEqual(down.stdout.split("\n").slice(1), [
    "local   session_a  assistant  the codeword is zebra-alpha",
    "node-b  session_b  assistant  the codeword is zebra-gamma",
    "unknown: node-c: Node node-c is unreachable.",
    "searched: local, node-b, node-c",
    "",
  ]);
});

void test("session search says no Session matches on any Node searched", async () => {
  const none: ScriptedAnswer = {
    ok: true,
    result: { items: [], method: "session.search" },
  };
  const empty = await fleetRun({ local: none, "node-b": none }, [
    "session",
    "search",
    "lemur",
  ]);
  assert.equal(empty.code, 0, empty.stderr);
  assert.equal(empty.stdout, "No Session matches.\nsearched: local, node-b\n");
});

void test("session search with --node asks that Node alone and prints its page as before", async () => {
  const one = await fleetRun(ZEBRA, [
    "--node",
    "node-b",
    "session",
    "search",
    "zebra",
  ]);
  assert.equal(one.code, 0, one.stderr);
  assert.deepEqual(one.seen, ["node-b session.search"]);
  assert.equal(
    one.stdout,
    "session_b\tassistant\tthe codeword is zebra-gamma\n",
  );
});

void test("session search refuses a cursor across Nodes before it asks any Node to search", async () => {
  const paged = await fleetRun(ZEBRA, [
    "session",
    "search",
    "zebra",
    "--after",
    "cursor_next-1",
  ]);
  assert.equal(paged.code, 64);
  assert.deepEqual(paged.seen, []);
  assert.match(paged.stderr, /--node <name>/u);
});
