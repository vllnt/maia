import assert from "node:assert/strict";
import test from "node:test";

import * as Effect from "effect/Effect";

import { type CliIo, makeCli } from "../index.js";
import {
  NO_REMOTE_NODES,
  type ScriptedAnswer,
  scriptedConnection,
  scriptedConnector,
  scriptedDependencies,
  scriptedTransport,
} from "../testing/scripted-node.js";

const at = "2026-11-03T12:00:00.000Z";
const connectionId = `githubconn_${"a".repeat(32)}`;
const linkId = `prlink_${"b".repeat(32)}`;
const sessionId = `session_${"c".repeat(32)}`;
const KEY_BODY = "ZXhhbXBsZS1rZXktYm9keS1ub3QtYS1yZWFsLWtleQ==";
// The label joins at runtime, so no private-key header sits in source.
const LABEL = ["PRIVATE", "KEY"].join(" ");
const KEY = `-----BEGIN ${LABEL}-----\n${KEY_BODY}\n-----END ${LABEL}-----\n`;

const connection = {
  appId: 12_345,
  connectionId,
  createdAt: at,
  installationId: 67_890,
  name: "example-app",
  revision: "1",
  state: "active",
  updatedAt: at,
} as const;
const link = {
  allowedAuthors: ["alice"],
  connectionId,
  createdAt: at,
  linkId,
  number: 7,
  repository: "example-org/example-repo",
  revision: "1",
  sessionId,
  updatedAt: at,
  watching: true,
} as const;
const receiptOf = (
  method: string,
  target: { readonly id: string; readonly type: string },
  revision: string,
) => ({
  actorId: "actor_local_user",
  aggregateRevision: revision,
  commandId: "command_gh1",
  createdAt: at,
  eventCursor: "3",
  method,
  receiptId: "receipt_gh1",
  schemaVersion: 1,
  state: "succeeded",
  target,
  updatedAt: at,
});
const created = (keyCustody: "kept" | "stored") => ({
  commandId: "command_gh1",
  connection,
  delivery: "new",
  keyCustody,
  method: "connection.github.create",
  receipt: receiptOf(
    "connection.github.create",
    { id: connectionId, type: "github-connection" },
    "1",
  ),
});
const createFlags = [
  "connection",
  "github",
  "create",
  "--name",
  "example-app",
  "--app-id",
  "12345",
  "--installation-id",
  "67890",
  "--private-key-stdin",
  "--command-id",
  "command_gh1",
] as const;

/** A scripted Node; `prompt` puts a person at a terminal who gives that answer. */
const fixture = (
  answer: (payload: unknown) => ScriptedAnswer,
  input = KEY,
  prompt?: string,
) => {
  const requests: unknown[] = [];
  const stdout: string[] = [];
  const stderr: string[] = [];
  const io: CliIo = {
    ...(prompt === undefined
      ? {}
      : { interactive: true, prompt: () => Effect.succeed(prompt) }),
    stderr: (text) => {
      stderr.push(text);
    },
    stdin: () => Effect.succeed(input),
    stdout: (text) => {
      stdout.push(text);
    },
  };
  const cli = makeCli(
    scriptedDependencies(
      scriptedConnector(
        scriptedConnection(scriptedTransport(answer, requests)),
      ),
      NO_REMOTE_NODES,
    ),
  );
  return {
    everything: () => [...stdout, ...stderr].join(""),
    requests,
    run: (argv: readonly string[]) => Effect.runPromise(cli(argv, "0.0.0", io)),
    stderr,
    stdout,
  };
};

const answering = (result: unknown, input = KEY) =>
  fixture(() => ({ ok: true, result }), input);

void test("connection github create sends the key once and prints none of it", async () => {
  const output = answering(created("stored"));
  assert.equal(await output.run(createFlags), 0);
  assert.deepEqual(output.requests, [
    {
      method: "connection.github.create",
      parameters: {
        appId: 12_345,
        commandId: "command_gh1",
        installationId: 67_890,
        name: "example-app",
        privateKey: KEY.trim(),
      },
    },
  ]);
  assert.equal(
    output.stdout.join(""),
    `${connectionId}\tactive\t1\texample-app\tapp=12345\tinstallation=67890\tstored\treceipt_gh1\tnew\n`,
  );
  assert.equal(output.everything().includes(KEY_BODY), false);
  const json = answering(created("stored"));
  assert.equal(await json.run(["--json", ...createFlags]), 0);
  assert.equal(json.everything().includes(KEY_BODY), false);
});

void test("connection github create says when the Node kept the key it already had", async () => {
  const text = answering(created("kept"));
  assert.equal(await text.run(createFlags), 0);
  assert.match(text.stderr.join(""), /keeps that key and ignored the one/u);
  const json = answering(created("kept"));
  assert.equal(await json.run(["--json", ...createFlags]), 0);
  assert.deepEqual(json.stderr, []);
});

void test("connection github create reads the key only from standard input", async () => {
  const withoutFlag = answering(created("stored"));
  assert.notEqual(
    await withoutFlag.run(
      createFlags.filter((flag) => flag !== "--private-key-stdin"),
    ),
    0,
  );
  const asArgument = answering(created("stored"));
  assert.notEqual(
    await asArgument.run([...createFlags, "--private-key", KEY_BODY]),
    0,
  );
  assert.deepEqual([...withoutFlag.requests, ...asArgument.requests], []);
  assert.equal(asArgument.everything().includes(KEY_BODY), false);
});

void test("connection github create refuses a key that is no PEM block, without echoing it", async () => {
  const marker = "not-a-key-secret-marker";
  const output = answering(created("stored"), marker);
  assert.notEqual(await output.run(createFlags), 0);
  assert.deepEqual(output.requests, []);
  assert.match(output.stderr.join(""), /Invalid GitHub Connection/u);
  assert.equal(output.everything().includes(marker), false);
});

void test("connection github create names the command id to retry when the key did not store", async () => {
  const output = fixture(() => ({
    error: {
      code: "storage_failed",
      message: "The key did not store.",
      retryable: false,
    },
    ok: false,
  }));
  assert.notEqual(await output.run(createFlags), 0);
  assert.match(output.stderr.join(""), /--command-id command_gh1/u);
  assert.equal(output.everything().includes(KEY_BODY), false);
});

void test("connection github show lists Connections, one by ID when given", async () => {
  const all = answering({
    connections: [connection],
    method: "connection.github.show",
  });
  assert.equal(await all.run(["connection", "github", "show"]), 0);
  assert.deepEqual(all.requests, [
    { method: "connection.github.show", parameters: {} },
  ]);
  assert.match(all.stdout.join(""), /^CONNECTION +STATE +REVISION +NAME/u);
  const one = answering({
    connections: [connection],
    method: "connection.github.show",
  });
  assert.equal(
    await one.run(["connection", "github", "show", connectionId]),
    0,
  );
  assert.deepEqual(one.requests, [
    { method: "connection.github.show", parameters: { connectionId } },
  ]);
});

void test("connection github revoke guards the revision it saw", async () => {
  const revoked = {
    commandId: "command_gh1",
    connection: { ...connection, revision: "2", state: "revoked" },
    delivery: "new",
    expectedRevision: "1",
    method: "connection.github.revoke",
    receipt: receiptOf(
      "connection.github.revoke",
      { id: connectionId, type: "github-connection" },
      "2",
    ),
  };
  const output = answering(revoked);
  assert.equal(
    await output.run([
      "connection",
      "github",
      "revoke",
      connectionId,
      "--expected-revision",
      "1",
      "--command-id",
      "command_gh1",
    ]),
    0,
  );
  assert.deepEqual(output.requests, [
    {
      method: "connection.github.revoke",
      parameters: {
        commandId: "command_gh1",
        connectionId,
        expectedRevision: "1",
      },
    },
  ]);
  assert.match(output.stdout.join(""), /revoked\t2\texample-app/u);
  const unguarded = answering(revoked);
  assert.notEqual(
    await unguarded.run(["connection", "github", "revoke", connectionId]),
    0,
  );
  assert.deepEqual(unguarded.requests, []);
});

const linked = {
  commandId: "command_gh1",
  delivery: "new",
  link: { ...link, allowedAuthors: [], watching: false },
  method: "pr.link",
  receipt: receiptOf("pr.link", { id: linkId, type: "pr-link" }, "1"),
};
const linkFlags = [
  "pr",
  "link",
  sessionId,
  "--connection",
  connectionId,
  "--repository",
  "example-org/example-repo",
  "--number",
  "7",
  "--command-id",
  "command_gh1",
] as const;

void test("pr link binds a Session to one pull request through a Connection", async () => {
  const output = answering(linked);
  assert.equal(await output.run(linkFlags), 0);
  assert.deepEqual(output.requests, [
    {
      method: "pr.link",
      parameters: {
        commandId: "command_gh1",
        connectionId,
        number: 7,
        repository: "example-org/example-repo",
        sessionId,
      },
    },
  ]);
  assert.match(
    output.stdout.join(""),
    new RegExp(
      `${linkId}\\texample-org/example-repo#7\\t${sessionId}\\tnot-watching\\t1\\tauthors=-`,
      "u",
    ),
  );
});

void test("pr link without --connection sends no Connection, so the Node reads through the host's gh", async () => {
  const { connectionId: _named, ...hostLink } = linked.link;
  const output = answering({ ...linked, link: hostLink });
  const flags = linkFlags.filter(
    (flag) => flag !== "--connection" && flag !== connectionId,
  );
  assert.equal(await output.run(flags), 0);
  assert.deepEqual(output.requests, [
    {
      method: "pr.link",
      parameters: {
        commandId: "command_gh1",
        number: 7,
        repository: "example-org/example-repo",
        sessionId,
      },
    },
  ]);
});

void test("pr link refuses a pull number that is not a positive integer", async () => {
  const output = answering(linked);
  const flags = linkFlags.map((flag) => (flag === "7" ? "0" : flag));
  assert.notEqual(await output.run(flags), 0);
  assert.deepEqual(output.requests, []);
});

void test("pr status shows what the Node saw and how many events woke the Session", async () => {
  const output = answering({
    method: "pr.status",
    sessionId,
    statuses: [
      {
        link,
        observation: {
          checks: { failed: 1, passed: 2, pending: 0 },
          headSha: "a".repeat(40),
          mergeable: "mergeable",
          observedAt: at,
          state: "open",
        },
        wakes: { delivered: 1, skipped: 2 },
      },
    ],
  });
  assert.equal(await output.run(["pr", "status", sessionId]), 0);
  assert.deepEqual(output.requests, [
    { method: "pr.status", parameters: { sessionId } },
  ]);
  assert.match(
    output.stdout.join(""),
    /open +failed=1,passed=2,pending=0 +mergeable +1 +2 +ok +- +- +- +-\n$/u,
  );
});

void test("pr status prints the address the Node read, in text and in JSON, and a dash when it read none", async () => {
  const webUrl = "https://code.example.test/a/b/-/changes/7";
  const reading = {
    checks: { failed: 0, passed: 1, pending: 0 },
    headSha: "a".repeat(40),
    mergeable: "mergeable",
    observedAt: at,
    state: "open",
  };
  const answer = {
    method: "pr.status",
    sessionId,
    statuses: [
      {
        link,
        observation: { ...reading, webUrl },
        wakes: { delivered: 0, skipped: 0 },
      },
      {
        link: { ...link, linkId: `prlink_${"d".repeat(32)}`, number: 8 },
        observation: reading,
        wakes: { delivered: 0, skipped: 0 },
      },
    ],
  };
  const text = answering(answer);
  assert.equal(await text.run(["pr", "status", sessionId]), 0);
  const [header, first, second] = text.stdout.join("").split("\n");
  assert.match(header ?? "", / +POLL +ADDRESS +REVIEW +READ +TITLE$/u);
  assert.match(
    first ?? "",
    / +ok +https:\/\/code\.example\.test\/a\/b\/-\/changes\/7 +- +- +-$/u,
  );
  assert.match(second ?? "", /#8 .* +ok +- +- +- +-$/u);
  const json = answering(answer);
  assert.equal(await json.run(["--json", "pr", "status", sessionId]), 0);
  assert.match(
    json.stdout.join(""),
    /"webUrl": ?"https:\/\/code\.example\.test\/a\/b\/-\/changes\/7"/u,
  );
  assert.equal(json.stdout.join("").split('"webUrl"').length, 2);
});

const PULL_URL = "https://github.com/example-org/example-repo/pull/7";

void test("pr link takes a pull request's address, and refuses one with --repository or --number", async () => {
  const { connectionId: _named, ...hostLink } = linked.link;
  const output = answering({ ...linked, link: hostLink });
  assert.equal(
    await output.run([
      "pr",
      "link",
      sessionId,
      PULL_URL,
      "--command-id",
      "command_gh1",
    ]),
    0,
  );
  assert.deepEqual(output.requests, [
    {
      method: "pr.link",
      parameters: { commandId: "command_gh1", sessionId, url: PULL_URL },
    },
  ]);
  const both = answering(linked);
  assert.notEqual(
    await both.run(["pr", "link", sessionId, PULL_URL, "--number", "7"]),
    0,
  );
  assert.match(both.everything(), /not both/u);
  assert.notEqual(
    await both.run(["pr", "link", sessionId, PULL_URL, `${PULL_URL}0`]),
    0,
  );
  assert.deepEqual(both.requests, []);
});

void test("pr unlink ends a link at its revision, and refuses one without a revision", async () => {
  const output = answering({
    commandId: "command_gh1",
    delivery: "new",
    expectedRevision: "1",
    link: { ...link, revision: "2", unlinkedAt: at, watching: false },
    method: "pr.unlink",
    receipt: receiptOf("pr.unlink", { id: linkId, type: "pr-link" }, "2"),
  });
  const flags = ["pr", "unlink", linkId, "--expected-revision", "1"];
  assert.equal(await output.run([...flags, "--command-id", "command_gh1"]), 0);
  assert.deepEqual(output.requests, [
    {
      method: "pr.unlink",
      parameters: { commandId: "command_gh1", expectedRevision: "1", linkId },
    },
  ]);
  assert.match(
    output.stdout.join(""),
    new RegExp(`${linkId}\\t.*\\tnot-watching\\t2\\t.*receipt_gh1\\tnew`, "u"),
  );
  const unguarded = answering({});
  assert.notEqual(await unguarded.run(["pr", "unlink", linkId]), 0);
  assert.deepEqual(unguarded.requests, []);
});

void test("pr status shows a host link's state, checks, review and title without watching, and why a read failed", async () => {
  const { connectionId: _named, ...hostLink } = link;
  const output = answering({
    method: "pr.status",
    sessionId,
    statuses: [
      {
        link: { ...hostLink, watching: false },
        summary: {
          checks: "failing",
          draft: false,
          mergeable: "conflicting",
          observedAt: at,
          review: "changes_requested",
          state: "open",
          title: "Fix the build",
          updatedAt: at,
          url: PULL_URL,
        },
        wakes: { delivered: 0, skipped: 0 },
      },
      {
        link: {
          ...hostLink,
          linkId: `prlink_${"d".repeat(32)}`,
          number: 8,
          watching: false,
        },
        summaryError: "gh_signed_out",
        wakes: { delivered: 0, skipped: 0 },
      },
    ],
  });
  assert.equal(await output.run(["pr", "status", sessionId]), 0);
  const [, first, second] = output.stdout.join("").split("\n");
  assert.match(
    first ?? "",
    /#7 .* +open +failing +conflicting +0 +0 +ok +https:\/\/github\.com\/example-org\/example-repo\/pull\/7 +changes_requested +ok +Fix the build$/u,
  );
  assert.match(
    second ?? "",
    /#8 .* +- +- +- +0 +0 +ok +- +- +gh_signed_out +-$/u,
  );
});

const watched = (watching: boolean, allowedAuthors: readonly string[]) => ({
  commandId: "command_gh1",
  delivery: "new",
  expectedRevision: "1",
  link: { ...link, allowedAuthors, revision: "2", watching },
  method: "pr.watch",
  receipt: receiptOf("pr.watch", { id: linkId, type: "pr-link" }, "2"),
});
const watchFlags = [
  "pr",
  "watch",
  linkId,
  "--expected-revision",
  "1",
  "--command-id",
  "command_gh1",
] as const;

/** The Session a watch wakes, as `session.show` reads it; `containment: "none"` is a host-authority Session. */
const shownSession = (containment?: "none") => ({
  method: "session.show",
  session: {
    ...(containment === undefined ? {} : { containment }),
    createdAt: at,
    id: sessionId,
    projectId: "project_01",
    revision: "3",
    schemaVersion: 4,
    state: "running",
    updatedAt: at,
    workspaceId: "workspace_01",
    workspaceRevision: "1",
  },
});

/** A Node that watches the pull request and shows its Session. */
const watchingNode = (containment?: "none") =>
  fixture((payload) => ({
    ok: true,
    result:
      typeof payload === "object" &&
      payload !== null &&
      "method" in payload &&
      payload.method === "session.show"
        ? shownSession(containment)
        : watched(true, []),
  }));

const sessionRead = {
  method: "session.show",
  parameters: { sessionId },
} as const;

void test("pr watch says up front that a host-authority Session's wakes will be refused", async () => {
  const host = watchingNode("none");
  assert.equal(await host.run(watchFlags), 0);
  assert.deepEqual(host.requests.at(-1), sessionRead);
  assert.equal(
    host.stderr.join(""),
    `Note: Session ${sessionId} has host authority, which only a person prompts. The Node records each wake of this pull request as refused, and 'maia pr status' counts it as skipped.\n`,
  );
  const contained = watchingNode();
  assert.equal(await contained.run(watchFlags), 0);
  assert.equal(contained.stderr.join(""), "");
  const json = watchingNode("none");
  assert.equal(await json.run([...watchFlags, "--json"]), 0);
  assert.equal(json.stderr.join(""), "");
});

void test("pr watch turns watching on with the authors it names, and off with --off", async () => {
  const on = answering(watched(true, ["alice", "bob"]));
  assert.equal(
    await on.run([...watchFlags, "--author", "alice", "--author", "bob"]),
    0,
  );
  assert.deepEqual(on.requests, [
    {
      method: "pr.watch",
      parameters: {
        allowedAuthors: ["alice", "bob"],
        commandId: "command_gh1",
        expectedRevision: "1",
        linkId,
        watching: true,
      },
    },
    sessionRead,
  ]);
  const off = answering(watched(false, []));
  assert.equal(await off.run([...watchFlags, "--off"]), 0);
  assert.deepEqual(off.requests, [
    {
      method: "pr.watch",
      parameters: {
        allowedAuthors: [],
        commandId: "command_gh1",
        expectedRevision: "1",
        linkId,
        watching: false,
      },
    },
  ]);
});

void test("pr watch with no author names none, so no comment wakes the Session", async () => {
  const output = answering(watched(true, []));
  assert.equal(await output.run(watchFlags), 0);
  assert.deepEqual(output.requests, [
    {
      method: "pr.watch",
      parameters: {
        allowedAuthors: [],
        commandId: "command_gh1",
        expectedRevision: "1",
        linkId,
        watching: true,
      },
    },
    sessionRead,
  ]);
});

void test("pr watch refuses --off with an author list, and a missing revision", async () => {
  const both = answering(watched(false, []));
  assert.notEqual(
    await both.run([...watchFlags, "--off", "--author", "alice"]),
    0,
  );
  const unguarded = answering(watched(true, []));
  assert.notEqual(await unguarded.run(["pr", "watch", linkId]), 0);
  assert.deepEqual([...both.requests, ...unguarded.requests], []);
});

const headSha = "0123456789abcdef0123456789abcdef01234567";
const rerunDigest = `sha256:${"d".repeat(64)}`;
const rerunProof = "p".repeat(43);
const validUntil = "2026-11-03T12:02:00.000Z";
const logsRead = {
  headSha,
  linkId,
  logs: [
    {
      checkRunId: 11,
      conclusion: "failure",
      name: "build",
      source: "actions",
      truncated: true,
      untrustedLogTail: "step 1\nerror: boom",
    },
  ],
  method: "pr.checks.log.read",
} as const;
const rerunPreview = {
  actorId: "actor_local_user",
  commandId: "command_gh1",
  headSha,
  inputDigest: rerunDigest,
  linkId,
  method: "pr.checks.rerun.preview",
  proof: rerunProof,
  runs: [
    { checkRunId: 11, name: "build", rerun: "supported" },
    { checkRunId: 21, name: "lint", rerun: "unsupported" },
  ],
  scope: "job-and-dependents",
  validUntil,
} as const;
const rerunDone = {
  actorId: "actor_local_user",
  commandId: "command_gh1",
  delivery: "new",
  headSha,
  inputDigest: rerunDigest,
  linkId,
  method: "pr.checks.rerun.confirm",
  receipt: receiptOf(
    "pr.checks.rerun.confirm",
    { id: `prrerun_${"e".repeat(40)}`, type: "pr-check-rerun" },
    "1",
  ),
  rerun: [11],
  scope: "job-and-dependents",
} as const;
const rerunConfirm = {
  method: "pr.checks.rerun.confirm",
  parameters: {
    commandId: "command_gh1",
    inputDigest: rerunDigest,
    linkId,
    proof: rerunProof,
    validUntil,
  },
} as const;

void test("pr checks log read reads one run's log tail under a header naming it", async () => {
  const output = answering(logsRead);
  assert.equal(
    await output.run([
      "pr",
      "checks",
      "log",
      "read",
      linkId,
      "--check-run",
      "11",
    ]),
    0,
  );
  assert.deepEqual(output.requests, [
    {
      method: "pr.checks.log.read",
      parameters: { checkRunId: 11, linkId },
    },
  ]);
  assert.equal(
    output.stdout.join(""),
    "check-run=11\tbuild\tfailure\tactions\ttruncated\nstep 1\nerror: boom\n",
  );
  const json = answering(logsRead);
  assert.equal(
    await json.run(["--json", "pr", "checks", "log", "read", linkId]),
    0,
  );
  assert.deepEqual(json.requests, [
    { method: "pr.checks.log.read", parameters: { linkId } },
  ]);
  assert.deepEqual(JSON.parse(json.stdout.join("")), {
    ok: true,
    result: { command: "pr.checks.log.read", result: logsRead },
  });
});

void test("pr checks log read refuses a check run that is no positive integer", async () => {
  const output = answering(logsRead);
  assert.notEqual(
    await output.run([
      "pr",
      "checks",
      "log",
      "read",
      linkId,
      "--check-run",
      "0",
    ]),
    0,
  );
  assert.deepEqual(output.requests, []);
});

void test("pr checks rerun --dry-run previews and reruns nothing", async () => {
  const output = answering(rerunPreview);
  assert.equal(
    await output.run([
      "pr",
      "checks",
      "rerun",
      linkId,
      "--command-id",
      "command_gh1",
      "--dry-run",
    ]),
    0,
  );
  assert.deepEqual(output.requests, [
    {
      method: "pr.checks.rerun.preview",
      parameters: { commandId: "command_gh1", linkId },
    },
  ]);
  const text = output.stdout.join("");
  assert.match(text, /11 +build +supported/u);
  assert.match(text, /21 +lint +unsupported/u);
  assert.doesNotMatch(text, new RegExp(rerunProof, "u"));
});

void test("pr checks rerun --yes previews, then confirms the exact preview", async () => {
  const output = fixture(
    (payload) => ({
      ok: true,
      result:
        Reflect.get(new Object(payload), "method") === "pr.checks.rerun.preview"
          ? rerunPreview
          : rerunDone,
    }),
    "",
  );
  assert.equal(
    await output.run([
      "pr",
      "checks",
      "rerun",
      linkId,
      "--command-id",
      "command_gh1",
      "--yes",
    ]),
    0,
  );
  assert.deepEqual(output.requests, [
    {
      method: "pr.checks.rerun.preview",
      parameters: { commandId: "command_gh1", linkId },
    },
    rerunConfirm,
  ]);
  assert.equal(
    output.stdout.join(""),
    `${linkId}\thead=${headSha}\trerun=11\tscope=job-and-dependents\treceipt_gh1\tnew\n`,
  );
});

void test("pr checks rerun --confirm-stdin confirms a piped preview and takes no link", async () => {
  const output = answering(
    rerunDone,
    JSON.stringify({ command: rerunPreview.method, result: rerunPreview }),
  );
  assert.equal(
    await output.run(["pr", "checks", "rerun", "--confirm-stdin"]),
    0,
  );
  assert.deepEqual(output.requests, [rerunConfirm]);
  const extra = answering(rerunDone, JSON.stringify(rerunPreview));
  assert.notEqual(
    await extra.run(["pr", "checks", "rerun", linkId, "--confirm-stdin"]),
    0,
  );
  assert.deepEqual(extra.requests, []);
});

const previewThenConfirm = (prompt?: string, preview: object = rerunPreview) =>
  fixture(
    (payload) => ({
      ok: true,
      result:
        Reflect.get(new Object(payload), "method") === "pr.checks.rerun.preview"
          ? preview
          : rerunDone,
    }),
    "",
    prompt,
  );

void test("pr checks rerun asks the person at the terminal, and a decline reruns nothing", async () => {
  const declined = previewThenConfirm("n");
  assert.equal(
    await declined.run([
      "pr",
      "checks",
      "rerun",
      linkId,
      "--command-id",
      "command_gh1",
    ]),
    1,
  );
  assert.deepEqual(
    declined.requests.map((request) =>
      String(Reflect.get(new Object(request), "method")),
    ),
    ["pr.checks.rerun.preview"],
  );
  assert.match(declined.stderr.join(""), /11 +build +supported/u);
  assert.match(declined.stderr.join(""), /nothing changed/u);
  const accepted = previewThenConfirm("y");
  assert.equal(
    await accepted.run([
      "pr",
      "checks",
      "rerun",
      linkId,
      "--command-id",
      "command_gh1",
    ]),
    0,
  );
  assert.equal(accepted.requests.length, 2);
});

void test("pr checks rerun refuses to run with no person to confirm and no flag", async () => {
  const output = previewThenConfirm();
  assert.notEqual(await output.run(["pr", "checks", "rerun", linkId]), 0);
  assert.deepEqual(output.requests, []);
  assert.match(output.stderr.join(""), /--dry-run/u);
});

void test("pr checks rerun --confirm-stdin takes its command ID from the preview alone", async () => {
  const output = answering(
    rerunDone,
    JSON.stringify({ command: rerunPreview.method, result: rerunPreview }),
  );
  assert.notEqual(
    await output.run([
      "pr",
      "checks",
      "rerun",
      "--confirm-stdin",
      "--command-id",
      "command_other",
    ]),
    0,
  );
  assert.deepEqual(output.requests, []);
});

void test("pr checks shows a code host's check name as one cell, above the prompt and in a log header", async () => {
  const spoofed = "build\tsupported\n99\u2028fake\u2029row";
  const asked = previewThenConfirm("n", {
    ...rerunPreview,
    runs: [{ checkRunId: 11, name: spoofed, rerun: "supported" }],
  });
  await asked.run([
    "pr",
    "checks",
    "rerun",
    linkId,
    "--command-id",
    "command_gh1",
  ]);
  const shown = asked.stderr.join("");
  assert.doesNotMatch(shown, /[\u2028\u2029]/u);
  assert.equal(
    shown.split("\n").filter((line) => line.includes("fake")).length,
    1,
  );
  assert.doesNotMatch(shown, /^99/mu);
  const logs = answering({
    ...logsRead,
    logs: [{ ...logsRead.logs[0], name: spoofed }],
  });
  assert.equal(await logs.run(["pr", "checks", "log", "read", linkId]), 0);
  const [header] = logs.stdout.join("").split("\n");
  assert.equal(header?.split("\t").length, 5);
  assert.doesNotMatch(logs.stdout.join(""), /[\u2028\u2029]/u);
});
