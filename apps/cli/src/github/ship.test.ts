import assert from "node:assert/strict";
import test from "node:test";

import * as Effect from "effect/Effect";

import { type CliIo, makeCli } from "../index.js";
import {
  exactReference,
  NO_REMOTE_NODES,
  type ScriptedAnswer,
  scriptedCall,
  scriptedConnection,
  scriptedConnector,
  scriptedDependencies,
  scriptedTransport,
} from "../testing/scripted-node.js";

const at = "2026-12-07T10:00:00.000Z";
const head = "a".repeat(40);
const sealed = {
  commandId: "command_ship",
  inputDigest: "d".repeat(64),
  proof: "p".repeat(43),
  validUntil: "2026-12-07T10:00:30.000Z",
} as const;
const shipConfirmation = {
  ...sealed,
  body: "",
  draft: true,
  headRevision: head,
  message: "Fix the login page",
  sessionId: "session_1",
  title: "Fix the login page",
  tree: "c".repeat(40),
} as const;
const shipPreview = {
  ...shipConfirmation,
  branch: "maia/workspace_1",
  commit: {
    author: { email: "1+octo@users.noreply.github.com", name: "Octo" },
    message: "Fix the login page",
  },
  deletions: 1,
  files: [
    { deletions: 1, insertions: 3, path: "src/app.ts", status: "modified" },
  ],
  insertions: 3,
  method: "session.git.ship.preview",
  pullRequest: { action: "create", base: "main" },
  push: { branch: "maia/workspace_1", commits: 1, repository: "acme/app" },
  totalFiles: 1,
} as const;
const receiptOf = (method: string, commandId: string, target: object) => ({
  actorId: "actor_local_user",
  aggregateRevision: "1",
  commandId,
  createdAt: at,
  eventCursor: "9",
  method,
  receiptId: "receipt_ship",
  schemaVersion: 1,
  state: "succeeded",
  target,
  updatedAt: at,
});
const shipped = {
  branch: "maia/workspace_1",
  commandId: "command_ship",
  committed: true,
  delivery: "new",
  method: "session.git.ship.confirm",
  pullRequest: {
    action: "created",
    number: 7,
    url: "https://github.com/acme/app/pull/7",
  },
  receipt: receiptOf("session.git.ship.confirm", "command_ship", {
    id: "session_1",
    type: "session",
  }),
  repository: "acme/app",
  revision: "e".repeat(40),
  sessionId: "session_1",
} as const;
const mergeConfirmation = {
  ...sealed,
  commandId: "command_merge",
  headRevision: head,
  mergeMethod: "squash",
  number: 7,
  repository: "acme/app",
} as const;
const mergePreview = {
  ...mergeConfirmation,
  allowedMethods: ["squash"],
  base: "main",
  head: "maia/workspace_1",
  mergeState: "clean",
  method: "pr.merge.preview",
  title: "Fix the login page",
  url: "https://github.com/acme/app/pull/7",
} as const;
const merged = {
  commandId: "command_merge",
  delivery: "new",
  headRevision: head,
  mergeMethod: "squash",
  mergeRevision: "f".repeat(40),
  method: "pr.merge.confirm",
  number: 7,
  outcome: "merged",
  receipt: receiptOf("pr.merge.confirm", "command_merge", {
    id: "acme:app:7",
    type: "pull-request",
  }),
  repository: "acme/app",
  url: "https://github.com/acme/app/pull/7",
} as const;

const answers: ReadonlyMap<string, ScriptedAnswer> = new Map([
  ["pr.merge.confirm", { ok: true, result: merged }],
  ["pr.merge.preview", { ok: true, result: mergePreview }],
  ["session.git.ship.confirm", { ok: true, result: shipped }],
  ["session.git.ship.preview", { ok: true, result: shipPreview }],
]);

const field = (value: unknown, name: string): unknown =>
  typeof value === "object" && value !== null
    ? Reflect.get(value, name)
    : undefined;

/** The CLI over one scripted Node answering by method; stdin is `input` as JSON. */
const fixture = (
  scripted: ReadonlyMap<string, ScriptedAnswer> = answers,
  input: unknown = shipPreview,
) => {
  const seen: unknown[] = [];
  const stdout: string[] = [];
  const stderr: string[] = [];
  const io: CliIo = {
    stderr: (text) => {
      stderr.push(text);
    },
    stdin: () => Effect.succeed(JSON.stringify(input)),
    stdout: (text) => {
      stdout.push(text);
    },
  };
  const answer = (payload: unknown): ScriptedAnswer =>
    exactReference(payload) ??
    scripted.get(String(field(payload, "method"))) ?? {
      error: {
        code: "command_not_implemented",
        message: "Not scripted.",
        retryable: false,
      },
      ok: false,
    };
  const cli = makeCli(
    scriptedDependencies(
      scriptedConnector(scriptedConnection(scriptedTransport(answer, seen))),
      { ...NO_REMOTE_NODES, call: scriptedCall(answer, seen) },
    ),
  );
  return {
    requests: () =>
      seen.filter(
        (request) => field(request, "method") !== "reference.resolve",
      ),
    run: (argv: readonly string[]) => Effect.runPromise(cli(argv, "0.0.0", io)),
    stderr: () => stderr.join(""),
    stdout: () => stdout.join(""),
  };
};

const SHIP = [
  "session",
  "ship",
  "session_1",
  "--draft",
  "--command-id",
  "command_ship",
] as const;

void test("session ship --dry-run previews the commit, push and pull request and ships nothing", async () => {
  const output = fixture();
  assert.equal(await output.run([...SHIP, "--dry-run"]), 0, output.stderr());
  assert.deepEqual(output.requests(), [
    {
      method: "session.git.ship.preview",
      parameters: {
        commandId: "command_ship",
        draft: true,
        sessionId: "session_1",
      },
    },
  ]);
  assert.match(output.stdout(), /^Branch: +maia\/workspace_1$/mu);
  assert.match(
    output.stdout(),
    /^Files: +1 \(\+3 -1\): modified src\/app\.ts$/mu,
  );
  assert.match(
    output.stdout(),
    /^Author: +Octo <1\+octo@users\.noreply\.github\.com>$/mu,
  );
  assert.match(output.stdout(), /^Pull request: +open a new one into main$/mu);
  assert.equal(output.stdout().includes(sealed.proof), false);
});

void test("session ship passes the person's message, title and body to the preview", async () => {
  const output = fixture();
  assert.equal(
    await output.run([
      "session",
      "ship",
      "session_1",
      "--commit-message",
      "Subject",
      "--title",
      "Title",
      "--body",
      "Why",
      "--command-id",
      "command_ship",
      "--dry-run",
    ]),
    0,
    output.stderr(),
  );
  assert.deepEqual(field(output.requests()[0], "parameters"), {
    body: "Why",
    commandId: "command_ship",
    message: "Subject",
    sessionId: "session_1",
    title: "Title",
  });
});

void test("session ship --yes confirms what the preview sealed, under the preview's receipt", async () => {
  const output = fixture();
  assert.equal(
    await output.run(["--json", ...SHIP, "--yes"]),
    0,
    output.stderr(),
  );
  assert.deepEqual(output.requests().at(-1), {
    method: "session.git.ship.confirm",
    parameters: shipConfirmation,
  });
  assert.deepEqual(JSON.parse(output.stdout()), {
    ok: true,
    result: { command: "session.git.ship.confirm", result: shipped },
  });
});

void test("session ship --confirm-stdin confirms a piped preview alone and refuses other input beside it", async () => {
  const output = fixture();
  assert.equal(
    await output.run(["session", "ship", "--confirm-stdin"]),
    0,
    output.stderr(),
  );
  assert.deepEqual(output.requests(), [
    { method: "session.git.ship.confirm", parameters: shipConfirmation },
  ]);
  assert.match(output.stdout(), /^Receipt: +receipt_ship$/mu);
  const mixed = fixture();
  assert.notEqual(
    await mixed.run(["session", "ship", "session_1", "--confirm-stdin"]),
    0,
  );
  assert.deepEqual(mixed.requests(), []);
});

void test("session ship reports the Node's refusal of the default branch and confirms nothing", async () => {
  const output = fixture(
    new Map([
      ...answers,
      [
        "session.git.ship.preview",
        {
          error: {
            code: "configuration_invalid",
            message:
              "The Session's branch main is the repository's default branch; ship from a Session branch.",
            retryable: false,
          },
          ok: false,
        },
      ],
    ]),
  );
  assert.notEqual(await output.run([...SHIP, "--yes"]), 0);
  assert.match(output.stderr(), /default branch/u);
  assert.deepEqual(
    output.requests().map((request) => field(request, "method")),
    ["session.git.ship.preview"],
  );
});

void test("pr merge reads the pull request from its address and merges at the head it previewed", async () => {
  const output = fixture(answers, mergePreview);
  assert.equal(
    await output.run([
      "pr",
      "merge",
      "https://github.com/acme/app/pull/7",
      "--command-id",
      "command_merge",
      "--yes",
    ]),
    0,
    output.stderr(),
  );
  assert.deepEqual(output.requests(), [
    {
      method: "pr.merge.preview",
      parameters: {
        commandId: "command_merge",
        number: 7,
        repository: "acme/app",
      },
    },
    { method: "pr.merge.confirm", parameters: mergeConfirmation },
  ]);
  assert.match(output.stdout(), /^Merge commit: +f{40}$/mu);
  assert.match(output.stdout(), /^Outcome: +merged$/mu);
});

void test("pr merge takes a repository and number with a method, and refuses a method no repository has", async () => {
  const output = fixture(answers, mergePreview);
  assert.equal(
    await output.run([
      "pr",
      "merge",
      "--repository",
      "acme/app",
      "--number",
      "7",
      "--method",
      "squash",
      "--command-id",
      "command_merge",
      "--dry-run",
    ]),
    0,
    output.stderr(),
  );
  assert.deepEqual(field(output.requests()[0], "parameters"), {
    commandId: "command_merge",
    mergeMethod: "squash",
    number: 7,
    repository: "acme/app",
  });
  const wrong = fixture(answers, mergePreview);
  assert.notEqual(
    await wrong.run([
      "pr",
      "merge",
      "https://github.com/acme/app/pull/7",
      "--method",
      "fast-forward",
      "--dry-run",
    ]),
    0,
  );
  assert.match(wrong.stderr(), /squash, merge or rebase/u);
  assert.deepEqual(wrong.requests(), []);
});

void test("pr merge reports a head that moved since the preview, and merges nothing", async () => {
  const output = fixture(
    new Map([
      ...answers,
      [
        "pr.merge.confirm",
        {
          error: {
            code: "storage_conflict",
            message: "The pull request's head moved since the merge preview.",
            retryable: false,
          },
          ok: false,
        },
      ],
    ]),
    mergePreview,
  );
  assert.notEqual(
    await output.run([
      "pr",
      "merge",
      "https://github.com/acme/app/pull/7",
      "--command-id",
      "command_merge",
      "--yes",
    ]),
    0,
  );
  assert.match(output.stderr(), /head moved/u);
});
