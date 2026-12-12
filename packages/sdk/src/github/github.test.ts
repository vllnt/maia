import assert from "node:assert/strict";
import test from "node:test";

import { MAIA_PROTOCOL_VERSION } from "@maiaos/protocol";
import { Effect } from "effect";

import { createLocalNodeClient, MaiaClientError } from "../index.js";

const AT = "2026-11-20T10:00:00.000Z";
// The label joins at runtime, so no private-key header sits in source.
const LABEL = ["PRIVATE", "KEY"].join(" ");
const PEM = [
  `-----BEGIN ${LABEL}-----`,
  "MIIBVQIBADANBgkqhkiG9w0BAQEFAASCAT8wggE7AgEAAkEA",
  `-----END ${LABEL}-----`,
].join("\n");
const connection = {
  appId: 12_345,
  connectionId: "connection_01",
  createdAt: AT,
  installationId: 67_890,
  name: "example-org",
  revision: "1",
  state: "active",
  updatedAt: AT,
} as const;
const link = {
  allowedAuthors: [],
  connectionId: "connection_01",
  createdAt: AT,
  linkId: "prlink_01",
  number: 12,
  repository: "example-org/example-repo",
  revision: "1",
  sessionId: "session_01",
  updatedAt: AT,
  watching: false,
} as const;
const receiptOf = (
  method: string,
  target: { readonly id: string; readonly type: string },
  aggregateRevision: string,
) =>
  ({
    actorId: "actor_local_user",
    aggregateRevision,
    commandId: "command_01",
    createdAt: AT,
    eventCursor: "7",
    method,
    receiptId: "receipt_01",
    schemaVersion: 1,
    state: "succeeded",
    target,
    updatedAt: AT,
  }) as const;

const createInput = {
  appId: 12_345,
  commandId: "command_01",
  installationId: 67_890,
  name: "example-org",
  privateKey: PEM,
} as const;
const createResult = {
  commandId: "command_01",
  connection,
  delivery: "new",
  keyCustody: "stored",
  method: "connection.github.create",
  receipt: receiptOf(
    "connection.github.create",
    { id: "connection_01", type: "github-connection" },
    "1",
  ),
} as const;
const revokeInput = {
  commandId: "command_01",
  connectionId: "connection_01",
  expectedRevision: "1",
} as const;
const revokeResult = {
  commandId: "command_01",
  connection: { ...connection, revision: "2", state: "revoked" },
  delivery: "new",
  expectedRevision: "1",
  method: "connection.github.revoke",
  receipt: receiptOf(
    "connection.github.revoke",
    { id: "connection_01", type: "github-connection" },
    "2",
  ),
} as const;
const linkInput = {
  commandId: "command_01",
  connectionId: "connection_01",
  number: 12,
  repository: "example-org/example-repo",
  sessionId: "session_01",
} as const;
const linkResult = {
  commandId: "command_01",
  delivery: "new",
  link,
  method: "pr.link",
  receipt: receiptOf("pr.link", { id: "prlink_01", type: "pr-link" }, "1"),
} as const;
const watchInput = {
  allowedAuthors: ["Alice"],
  commandId: "command_01",
  expectedRevision: "1",
  linkId: "prlink_01",
  watching: true,
} as const;
const watchResult = {
  commandId: "command_01",
  delivery: "new",
  expectedRevision: "1",
  link: { ...link, allowedAuthors: ["alice"], revision: "2", watching: true },
  method: "pr.watch",
  receipt: receiptOf("pr.watch", { id: "prlink_01", type: "pr-link" }, "2"),
} as const;
const unlinkInput = {
  commandId: "command_01",
  expectedRevision: "1",
  linkId: "prlink_01",
} as const;
const unlinkResult = {
  commandId: "command_01",
  delivery: "new",
  expectedRevision: "1",
  link: { ...link, revision: "2", unlinkedAt: AT },
  method: "pr.unlink",
  receipt: receiptOf("pr.unlink", { id: "prlink_01", type: "pr-link" }, "2"),
} as const;
const showResult = {
  connections: [connection],
  method: "connection.github.show",
} as const;
const statusResult = {
  method: "pr.status",
  sessionId: "session_01",
  statuses: [{ link, wakes: { delivered: 0, skipped: 0 } }],
} as const;

const clientFor = (result: unknown, seen: unknown[] = []) =>
  createLocalNodeClient({
    request: (envelope) => {
      seen.push(envelope.payload);
      return Effect.runPromise(
        Effect.succeed({
          correlationId: envelope.messageId,
          kind: "response" as const,
          messageId: "response_01",
          payload: { ok: true as const, result },
          protocolVersion: MAIA_PROTOCOL_VERSION,
        }),
      );
    },
  });
const options = { messageId: "request_01" };
const failsWith = (code: string) => (error: unknown) =>
  error instanceof MaiaClientError && error.code === code;

void test("GitHub SDK maps its seven operations to their methods losslessly", async () => {
  const seen: unknown[] = [];
  assert.deepEqual(
    await clientFor(createResult, seen).createGithubConnection(
      createInput,
      options,
    ),
    createResult,
  );
  assert.deepEqual(
    await clientFor(showResult, seen).showGithubConnections({}, options),
    showResult,
  );
  assert.deepEqual(
    await clientFor(revokeResult, seen).revokeGithubConnection(
      revokeInput,
      options,
    ),
    revokeResult,
  );
  assert.deepEqual(
    await clientFor(linkResult, seen).linkPullRequest(linkInput, options),
    linkResult,
  );
  assert.deepEqual(
    await clientFor(statusResult, seen).showPullRequestStatus(
      { sessionId: "session_01" },
      options,
    ),
    statusResult,
  );
  assert.deepEqual(
    await clientFor(watchResult, seen).watchPullRequest(watchInput, options),
    watchResult,
  );
  assert.deepEqual(
    await clientFor(unlinkResult, seen).unlinkPullRequest(unlinkInput, options),
    unlinkResult,
  );
  assert.deepEqual(
    seen.map((payload) => String(Reflect.get(new Object(payload), "method"))),
    [
      "connection.github.create",
      "connection.github.show",
      "connection.github.revoke",
      "pr.link",
      "pr.status",
      "pr.watch",
      "pr.unlink",
    ],
  );
});

void test("a link by address matches the repository and number the address names", async () => {
  const { number: _number, repository: _repository, ...rest } = linkInput;
  const urlInput = {
    ...rest,
    url: "https://github.com/example-org/example-repo/pull/12/files",
  };
  assert.deepEqual(
    await clientFor(linkResult).linkPullRequest(urlInput, options),
    linkResult,
  );
  await assert.rejects(
    clientFor({ ...linkResult, link: { ...link, number: 13 } }).linkPullRequest(
      urlInput,
      options,
    ),
    failsWith("outcome_unknown"),
  );
});

void test("an unlink whose result is another link, or still linked, is an unknown outcome", async () => {
  await assert.rejects(
    clientFor({
      ...unlinkResult,
      link: { ...unlinkResult.link, linkId: "prlink_02" },
      receipt: receiptOf(
        "pr.unlink",
        { id: "prlink_02", type: "pr-link" },
        "2",
      ),
    }).unlinkPullRequest(unlinkInput, options),
    failsWith("outcome_unknown"),
  );
  const { unlinkedAt: _unlinkedAt, ...stillLinked } = unlinkResult.link;
  await assert.rejects(
    clientFor({ ...unlinkResult, link: stillLinked }).unlinkPullRequest(
      unlinkInput,
      options,
    ),
    failsWith("outcome_unknown"),
  );
});

void test("a mutation whose result differs from its request is an unknown outcome", async () => {
  await Promise.all([
    assert.rejects(
      clientFor({
        ...createResult,
        connection: { ...connection, name: "other-org" },
      }).createGithubConnection(createInput, options),
      failsWith("outcome_unknown"),
    ),
    assert.rejects(
      clientFor({
        ...createResult,
        connection: { ...connection, installationId: 1 },
      }).createGithubConnection(createInput, options),
      failsWith("outcome_unknown"),
    ),
    assert.rejects(
      clientFor({
        ...revokeResult,
        expectedRevision: "2",
      }).revokeGithubConnection(revokeInput, options),
      failsWith("outcome_unknown"),
    ),
    assert.rejects(
      clientFor({
        ...linkResult,
        link: { ...link, sessionId: "session_02" },
      }).linkPullRequest(linkInput, options),
      failsWith("outcome_unknown"),
    ),
    assert.rejects(
      clientFor({
        ...watchResult,
        link: { ...watchResult.link, allowedAuthors: ["bob"] },
      }).watchPullRequest(watchInput, options),
      failsWith("outcome_unknown"),
    ),
    assert.rejects(
      clientFor({
        ...watchResult,
        link: { ...watchResult.link, watching: false },
      }).watchPullRequest(watchInput, options),
      failsWith("outcome_unknown"),
    ),
  ]);
});

void test("a link without a Connection reads through the host's gh, and a result naming one is an unknown outcome", async () => {
  const { connectionId: _input, ...hostInput } = linkInput;
  const { connectionId: _link, ...hostLink } = link;
  const hostResult = { ...linkResult, link: hostLink };
  assert.deepEqual(
    await clientFor(hostResult).linkPullRequest(hostInput, options),
    hostResult,
  );
  await assert.rejects(
    clientFor(linkResult).linkPullRequest(hostInput, options),
    failsWith("outcome_unknown"),
  );
});

void test("a link matches its repository whatever the case, and a watch matches logins whatever the case", async () => {
  assert.deepEqual(
    await clientFor({
      ...linkResult,
      link: { ...link, repository: "Example-Org/Example-Repo" },
    }).linkPullRequest(linkInput, options),
    {
      ...linkResult,
      link: { ...link, repository: "Example-Org/Example-Repo" },
    },
  );
  assert.deepEqual(
    await clientFor(watchResult).watchPullRequest(watchInput, options),
    watchResult,
  );
});

void test("a read that answers another request is an invalid response", async () => {
  await assert.rejects(
    clientFor(statusResult).showPullRequestStatus(
      { sessionId: "session_02" },
      options,
    ),
    failsWith("invalid_response"),
  );
  await assert.rejects(
    clientFor({
      connections: [{ ...connection, connectionId: "connection_02" }],
      method: "connection.github.show",
    }).showGithubConnections({ connectionId: "connection_01" }, options),
    failsWith("invalid_response"),
  );
});

/** A status whose one reading carries this address. */
const read = (webUrl: string) => ({
  ...statusResult,
  statuses: [
    {
      link,
      observation: {
        checks: { failed: 0, passed: 1, pending: 0 },
        headSha: "a".repeat(40),
        mergeable: "mergeable",
        observedAt: AT,
        state: "open",
        webUrl,
      },
      wakes: { delivered: 0, skipped: 0 },
    },
  ],
});

void test("a status carries the pull request's address as the Node read it, and refuses one that is no address", async () => {
  const address = "https://code.example.test/a/b/-/changes/7";
  const status = await clientFor(read(address)).showPullRequestStatus(
    { sessionId: "session_01" },
    options,
  );
  assert.equal(status.statuses[0]?.observation?.webUrl, address);
  await assert.rejects(
    clientFor(
      read("https://user:secret@code.example.test/a"),
    ).showPullRequestStatus({ sessionId: "session_01" }, options),
    failsWith("invalid_response"),
  );
});

void test("a response that carries key material is refused", async () => {
  await assert.rejects(
    clientFor({ ...createResult, privateKey: PEM }).createGithubConnection(
      createInput,
      options,
    ),
    failsWith("outcome_unknown"),
  );
});

const HEAD = "a".repeat(40);
const mergeConfirmation = {
  commandId: "command_01",
  headRevision: HEAD,
  inputDigest: "d".repeat(64),
  mergeMethod: "squash",
  number: 12,
  proof: "B".repeat(43),
  repository: "example-org/example-repo",
  validUntil: AT,
} as const;
const mergePreview = {
  ...mergeConfirmation,
  allowedMethods: ["squash"],
  base: "main",
  head: "maia/fix",
  mergeState: "clean",
  method: "pr.merge.preview",
  title: "Fix the build",
  url: "https://github.com/example-org/example-repo/pull/12",
} as const;
const merged = {
  commandId: "command_01",
  delivery: "new",
  headRevision: HEAD,
  mergeMethod: "squash",
  mergeRevision: "c".repeat(40),
  method: "pr.merge.confirm",
  number: 12,
  outcome: "merged",
  receipt: receiptOf(
    "pr.merge.confirm",
    { id: "example-org:example-repo:12", type: "pull-request" },
    "1",
  ),
  repository: "example-org/example-repo",
  url: "https://github.com/example-org/example-repo/pull/12",
} as const;

void test("a merge previews the pull request, then confirms it under a receipt for that pull request", async () => {
  const seen: unknown[] = [];
  const preview = {
    commandId: "command_01",
    number: 12,
    repository: "example-org/example-repo",
  } as const;
  assert.deepEqual(
    await clientFor(mergePreview, seen).previewPullRequestMerge(
      preview,
      options,
    ),
    mergePreview,
  );
  assert.deepEqual(
    await clientFor(merged, seen).confirmPullRequestMerge(
      mergeConfirmation,
      options,
    ),
    merged,
  );
  assert.deepEqual(seen, [
    { method: "pr.merge.preview", parameters: preview },
    { method: "pr.merge.confirm", parameters: mergeConfirmation },
  ]);
  await assert.rejects(
    clientFor(mergePreview).previewPullRequestMerge(
      { ...preview, number: 13 },
      options,
    ),
    failsWith("invalid_response"),
  );
});

void test("a merge whose receipt names another command or pull request is an unknown outcome", async () => {
  const otherTarget = {
    ...merged,
    receipt: {
      ...merged.receipt,
      target: { id: "example-org:example-repo:13", type: "pull-request" },
    },
  };
  const otherType = {
    ...merged,
    receipt: {
      ...merged.receipt,
      target: { id: "example-org:example-repo:12", type: "session" },
    },
  };
  await Promise.all([
    assert.rejects(
      clientFor(merged).confirmPullRequestMerge(
        { ...mergeConfirmation, number: 13 },
        options,
      ),
      failsWith("outcome_unknown"),
    ),
    assert.rejects(
      clientFor(merged).confirmPullRequestMerge(
        { ...mergeConfirmation, commandId: "command_02" },
        options,
      ),
      failsWith("outcome_unknown"),
    ),
    assert.rejects(
      clientFor(otherTarget).confirmPullRequestMerge(
        mergeConfirmation,
        options,
      ),
      failsWith("outcome_unknown"),
    ),
    assert.rejects(
      clientFor(otherType).confirmPullRequestMerge(mergeConfirmation, options),
      failsWith("outcome_unknown"),
    ),
  ]);
});

void test("a merge whose receipt belongs to another method, or whose result used another merge method, is an unknown outcome", async () => {
  const otherMethod = {
    ...merged,
    receipt: { ...merged.receipt, method: "pr.link" },
  };
  await Promise.all([
    assert.rejects(
      clientFor(otherMethod).confirmPullRequestMerge(
        mergeConfirmation,
        options,
      ),
      failsWith("outcome_unknown"),
    ),
    assert.rejects(
      clientFor({ ...merged, mergeMethod: "rebase" }).confirmPullRequestMerge(
        mergeConfirmation,
        options,
      ),
      failsWith("outcome_unknown"),
    ),
  ]);
});

void test("a merge confirmation without its sealed proof never leaves the client", async () => {
  const seen: unknown[] = [];
  await assert.rejects(
    clientFor(merged, seen).confirmPullRequestMerge(
      { ...mergeConfirmation, proof: "short" },
      options,
    ),
    failsWith("invalid_request"),
  );
  assert.deepEqual(seen, []);
});
