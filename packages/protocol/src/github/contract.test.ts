import { describe, expect, it } from "vitest";

import { workerToolDefinitions } from "../coordinator-tool/index.js";
import { MAIA_FEATURE_OPERATIONS } from "../feature/index.js";
import {
  LOCAL_NODE_REQUEST_METHODS,
  localNodeRequestPayloadSchema,
  localNodeSuccessResultSchema,
  RECEIPT_LIST_FILTER_METHODS,
} from "../local-node/index.js";

import {
  connectionGithubCreateParametersSchema as create,
  connectionGithubCreateResultSchema as createResult,
  connectionGithubRevokeParametersSchema as revoke,
  connectionGithubRevokeResultSchema as revokeResult,
  connectionGithubShowParametersSchema as show,
  connectionGithubShowResultSchema as showResult,
  MAX_PR_CHECK_LOG_TAIL_BYTES,
  prChecksLogReadParametersSchema as logRead,
  prChecksLogReadResultSchema as logReadResult,
  prChecksRerunConfirmParametersSchema as rerunConfirm,
  prChecksRerunConfirmResultSchema as rerunConfirmResult,
  prChecksRerunPreviewParametersSchema as rerunPreview,
  prChecksRerunPreviewResultSchema as rerunPreviewResult,
  prLinkParametersSchema as linkParameters,
  prLinkResultSchema as linkResult,
  prStatusParametersSchema as status,
  prStatusResultSchema as statusResult,
  prUnlinkParametersSchema as unlink,
  prUnlinkResultSchema as unlinkResult,
  prWatchParametersSchema as watch,
  prWatchResultSchema as watchResult,
  prWebUrlSchema as webUrl,
  pullRequestOfUrl,
} from "./index.js";

const agentAccess = (method: string) =>
  MAIA_FEATURE_OPERATIONS.find((entry) => entry.method === method)?.projections
    .agent.access;

/** The Session tool group an operation projects to, if any. */
const sessionGroupOf = (method: string): string | undefined => {
  const projections = MAIA_FEATURE_OPERATIONS.find(
    (entry) => entry.method === method,
  )?.projections;
  return projections !== undefined && "session" in projections
    ? projections.session.group
    : undefined;
};

/** One failed Actions run's log tail. */
const tail = (checkRunId: number, text: string) => ({
  checkRunId,
  conclusion: "failure",
  name: `job ${String(checkRunId)}`,
  source: "actions",
  truncated: false,
  untrustedLogTail: text,
});

// The label joins at runtime, so no private-key header sits in source.
const LABEL = ["PRIVATE", "KEY"].join(" ");
const PEM = [
  `-----BEGIN ${LABEL}-----`,
  "MIIBVQIBADANBgkqhkiG9w0BAQEFAASCAT8wggE7AgEAAkEA",
  `-----END ${LABEL}-----`,
].join("\n");
const AT = "2026-11-20T10:00:00.000Z";

const connection = {
  appId: 12_345,
  connectionId: "connection_gh1",
  createdAt: AT,
  installationId: 67_890,
  name: "example-org",
  revision: "1",
  state: "active",
  updatedAt: AT,
} as const;
const link = {
  allowedAuthors: [],
  connectionId: "connection_gh1",
  createdAt: AT,
  linkId: "prlink_1",
  number: 12,
  repository: "example-org/example-repo",
  revision: "1",
  sessionId: "session_1",
  updatedAt: AT,
  watching: false,
} as const;
const receiptOf = (
  method: string,
  target: { readonly id: string; readonly type: string },
  aggregateRevision: string,
) => ({
  actorId: "actor_local_user",
  aggregateRevision,
  commandId: "command_1",
  createdAt: AT,
  eventCursor: "7",
  method,
  receiptId: "receipt_1",
  schemaVersion: 1,
  state: "succeeded",
  target,
  updatedAt: AT,
});

const URL = "https://github.com/example-org/example-repo/pull/12";

describe("pull request links by address, unlinks and summaries", () => {
  it("links by repository and number or by an address on github.com, never both", () => {
    const base = { commandId: "command_1", sessionId: "session_1" };
    [
      { ...base, number: 12, repository: "example-org/example-repo" },
      { ...base, url: URL },
      { ...base, url: `${URL}/files` },
      { ...base, url: `${URL}#issuecomment-1` },
      { ...base, connectionId: "connection_gh1", url: URL },
    ].forEach((candidate) => {
      expect(linkParameters.safeParse(candidate).success).toBe(true);
    });
    [
      base,
      { ...base, number: 12, repository: "example-org/example-repo", url: URL },
      { ...base, number: 12, url: URL },
      { ...base, repository: "example-org/example-repo" },
      { ...base, url: "https://gitlab.com/example-org/example-repo/pull/12" },
      { ...base, url: "http://github.com/example-org/example-repo/pull/12" },
      { ...base, url: "https://github.com/example-org/example-repo/issues/12" },
      { ...base, url: "https://github.com/example-org/../pull/12" },
      { ...base, url: "https://github.com/example-org/example-repo/pull/0" },
      {
        ...base,
        url: "https://github.com/example-org/example-repo/pull/9999999999",
      },
      { ...base, url: `${URL} ` },
      { ...base, extra: true, url: URL },
    ].forEach((candidate) => {
      expect(linkParameters.safeParse(candidate).success).toBe(false);
    });
  });

  it("reads the repository and number an address names", () => {
    expect(pullRequestOfUrl(`${URL}/checks?x=1`)).toEqual({
      number: 12,
      repository: "example-org/example-repo",
    });
    expect(pullRequestOfUrl("https://example.com/a/b/pull/1")).toBeUndefined();
    expect(pullRequestOfUrl("example-org/example-repo#12")).toBeUndefined();
  });

  it("unlinks by the link's revision and returns it ended and unwatched", () => {
    const parameters = {
      commandId: "command_1",
      expectedRevision: "2",
      linkId: "prlink_1",
    };
    expect(unlink.safeParse(parameters).success).toBe(true);
    [
      { ...parameters, expectedRevision: "0" },
      { ...parameters, linkId: undefined },
      { ...parameters, sessionId: "session_1" },
    ].forEach((candidate) => {
      expect(unlink.safeParse(candidate).success).toBe(false);
    });
    const result = {
      commandId: "command_1",
      delivery: "new",
      expectedRevision: "2",
      link: { ...link, revision: "3", unlinkedAt: AT },
      method: "pr.unlink",
      receipt: receiptOf("pr.unlink", { id: "prlink_1", type: "pr-link" }, "3"),
    };
    expect(unlinkResult.safeParse(result).success).toBe(true);
    [
      { ...result, link: { ...result.link, unlinkedAt: undefined } },
      { ...result, link: { ...result.link, watching: true } },
      { ...result, link: { ...result.link, revision: "4" } },
    ].forEach((candidate) => {
      expect(unlinkResult.safeParse(candidate).success).toBe(false);
    });
  });

  it("shows each linked pull request's summary, or why it could not be read, and no ended link", () => {
    const summary = {
      checks: "passing",
      draft: false,
      mergeable: "mergeable",
      observedAt: AT,
      review: "approved",
      state: "open",
      title: "Add the list window",
      updatedAt: AT,
      url: URL,
    };
    const result = {
      method: "pr.status",
      sessionId: "session_1",
      statuses: [{ link, summary, wakes: { delivered: 0, skipped: 0 } }],
    };
    expect(statusResult.safeParse(result).success).toBe(true);
    const withEntry = (entry: Record<string, unknown>) => ({
      ...result,
      statuses: [{ link, wakes: { delivered: 0, skipped: 0 }, ...entry }],
    });
    expect(
      statusResult.safeParse(withEntry({ summaryError: "gh_signed_out" }))
        .success,
    ).toBe(true);
    [
      withEntry({ summary, summaryError: "unavailable" }),
      withEntry({ summary: { ...summary, title: "" } }),
      withEntry({ summary: { ...summary, checks: "red" } }),
      withEntry({ summary: { ...summary, body: "x" } }),
      withEntry({ summaryError: "token_expired" }),
      withEntry({ link: { ...link, unlinkedAt: AT } }),
    ].forEach((candidate) => {
      expect(statusResult.safeParse(candidate).success).toBe(false);
    });
  });
});

describe("github contract", () => {
  it("creates a Connection from the App, its installation and the key, and takes nothing else", () => {
    const parameters = {
      appId: 12_345,
      commandId: "command_1",
      installationId: 67_890,
      name: "example-org",
      privateKey: PEM,
    };
    expect(create.safeParse(parameters).success).toBe(true);
    [
      { ...parameters, appId: 0 },
      { ...parameters, appId: 1.5 },
      { ...parameters, installationId: -1 },
      { ...parameters, name: "Example Org" },
      { ...parameters, privateKey: "not a key" },
      { ...parameters, privateKey: `${PEM}${"A".repeat(5000)}` },
      { ...parameters, token: "x" },
    ].forEach((candidate) => {
      expect(create.safeParse(candidate).success).toBe(false);
    });
    expect(
      create.safeParse({ ...parameters, commandId: undefined }).success,
    ).toBe(false);
  });

  it("never carries key material in a Connection or its result", () => {
    const result = {
      commandId: "command_1",
      connection,
      delivery: "new",
      keyCustody: "stored",
      method: "connection.github.create",
      receipt: receiptOf(
        "connection.github.create",
        { id: "connection_gh1", type: "github-connection" },
        "1",
      ),
    };
    expect(createResult.safeParse(result).success).toBe(true);
    expect(
      createResult.safeParse({ ...result, keyCustody: "kept" }).success,
    ).toBe(true);
    ["privateKey", "key", "token", "jwt"].forEach((field) => {
      expect(
        createResult.safeParse({
          ...result,
          connection: { ...connection, [field]: "x" },
        }).success,
      ).toBe(false);
      expect(createResult.safeParse({ ...result, [field]: "x" }).success).toBe(
        false,
      );
    });
  });

  it("refuses a create result whose receipt names another target or revision", () => {
    const result = {
      commandId: "command_1",
      connection,
      delivery: "new",
      keyCustody: "stored",
      method: "connection.github.create",
      receipt: receiptOf(
        "connection.github.create",
        { id: "connection_gh1", type: "github-connection" },
        "1",
      ),
    };
    [
      {
        ...result,
        receipt: {
          ...result.receipt,
          target: { id: "other", type: "github-connection" },
        },
      },
      { ...result, receipt: { ...result.receipt, aggregateRevision: "2" } },
      { ...result, receipt: { ...result.receipt, method: "pr.link" } },
      { ...result, connection: { ...connection, revision: "2" } },
      { ...result, connection: { ...connection, state: "revoked" } },
    ].forEach((candidate) => {
      expect(createResult.safeParse(candidate).success).toBe(false);
    });
  });

  it("shows one Connection or every Connection, and lists each once", () => {
    expect(show.safeParse({}).success).toBe(true);
    expect(show.safeParse({ connectionId: "connection_gh1" }).success).toBe(
      true,
    );
    expect(show.safeParse({ connectionId: "" }).success).toBe(false);
    expect(show.safeParse({ all: true }).success).toBe(false);
    const listing = {
      connections: [connection],
      method: "connection.github.show",
    };
    expect(showResult.safeParse(listing).success).toBe(true);
    expect(
      showResult.safeParse({
        ...listing,
        connections: [connection, connection],
      }).success,
    ).toBe(false);
  });

  it("revokes by exact ID at an expected revision and records the revoked state one revision on", () => {
    expect(
      revoke.safeParse({
        commandId: "command_1",
        connectionId: "connection_gh1",
        expectedRevision: "1",
      }).success,
    ).toBe(true);
    expect(
      revoke.safeParse({
        commandId: "command_1",
        connectionId: "connection_gh1",
      }).success,
    ).toBe(false);
    const result = {
      commandId: "command_1",
      connection: { ...connection, revision: "2", state: "revoked" },
      delivery: "new",
      expectedRevision: "1",
      method: "connection.github.revoke",
      receipt: receiptOf(
        "connection.github.revoke",
        { id: "connection_gh1", type: "github-connection" },
        "2",
      ),
    };
    expect(revokeResult.safeParse(result).success).toBe(true);
    expect(
      revokeResult.safeParse({ ...result, expectedRevision: "2" }).success,
    ).toBe(false);
    expect(
      revokeResult.safeParse({
        ...result,
        connection: { ...result.connection, state: "active" },
      }).success,
    ).toBe(false);
  });

  it("links a pull request of one repository to one Session and never opens one", () => {
    const parameters = {
      commandId: "command_1",
      connectionId: "connection_gh1",
      number: 12,
      repository: "example-org/example-repo",
      sessionId: "session_1",
    };
    expect(linkParameters.safeParse(parameters).success).toBe(true);
    [
      { ...parameters, repository: "example-org" },
      { ...parameters, repository: "example-org/.." },
      { ...parameters, repository: "example-org/example-repo/extra" },
      {
        ...parameters,
        repository: "https://example.com/example-org/example-repo",
      },
      { ...parameters, number: 0 },
      { ...parameters, number: 1.5 },
      { ...parameters, title: "Open a pull request" },
      { ...parameters, base: "main", head: "feature" },
    ].forEach((candidate) => {
      expect(linkParameters.safeParse(candidate).success).toBe(false);
    });
    const result = {
      commandId: "command_1",
      delivery: "new",
      link,
      method: "pr.link",
      receipt: receiptOf("pr.link", { id: "prlink_1", type: "pr-link" }, "1"),
    };
    expect(linkResult.safeParse(result).success).toBe(true);
    expect(
      linkResult.safeParse({ ...result, link: { ...link, watching: true } })
        .success,
    ).toBe(false);
  });

  it("links without a Connection, read through the host's gh CLI (D-461)", () => {
    const { connectionId: _app, ...hostParameters } = {
      commandId: "command_1",
      connectionId: "connection_gh1",
      number: 12,
      repository: "example-org/example-repo",
      sessionId: "session_1",
    };
    expect(linkParameters.safeParse(hostParameters).success).toBe(true);
    expect(
      linkParameters.safeParse({ ...hostParameters, connectionId: "" }).success,
    ).toBe(false);
    const { connectionId: _linkApp, ...hostLink } = link;
    expect(
      linkResult.safeParse({
        commandId: "command_1",
        delivery: "new",
        link: hostLink,
        method: "pr.link",
        receipt: receiptOf("pr.link", { id: "prlink_1", type: "pr-link" }, "1"),
      }).success,
    ).toBe(true);
  });

  it("watches with an exact allow-list of distinct logins and nothing wider", () => {
    const parameters = {
      allowedAuthors: ["alice", "review-bot[bot]"],
      commandId: "command_1",
      expectedRevision: "1",
      linkId: "prlink_1",
      watching: true,
    };
    expect(watch.safeParse(parameters).success).toBe(true);
    expect(
      watch.safeParse({ ...parameters, allowedAuthors: [], watching: false })
        .success,
    ).toBe(true);
    [
      { ...parameters, allowedAuthors: ["alice", "Alice"] },
      { ...parameters, allowedAuthors: ["*"] },
      { ...parameters, allowedAuthors: ["not a login"] },
      {
        ...parameters,
        allowedAuthors: Array.from(
          { length: 21 },
          (_, index) => `user${String(index)}`,
        ),
      },
      { ...parameters, linkId: undefined },
      { ...parameters, expectedRevision: "0" },
      { ...parameters, all: true },
    ].forEach((candidate) => {
      expect(watch.safeParse(candidate).success).toBe(false);
    });
    const result = {
      commandId: "command_1",
      delivery: "new",
      expectedRevision: "1",
      link: {
        ...link,
        allowedAuthors: ["alice"],
        revision: "2",
        watching: true,
      },
      method: "pr.watch",
      receipt: receiptOf("pr.watch", { id: "prlink_1", type: "pr-link" }, "2"),
    };
    expect(watchResult.safeParse(result).success).toBe(true);
    expect(
      watchResult.safeParse({ ...result, expectedRevision: "2" }).success,
    ).toBe(false);
  });

  it("reports a Session's links with the last reading, why a poll failed and the wakes by outcome", () => {
    expect(status.safeParse({ sessionId: "session_1" }).success).toBe(true);
    expect(status.safeParse({}).success).toBe(false);
    expect(
      status.safeParse({ all: true, sessionId: "session_1" }).success,
    ).toBe(false);
    const entry = {
      link,
      observation: {
        checks: { failed: 1, passed: 2, pending: 0 },
        headSha: "a".repeat(40),
        mergeable: "mergeable",
        observedAt: AT,
        state: "open",
      },
      wakes: { delivered: 1, skipped: 2 },
    };
    const result = {
      method: "pr.status",
      sessionId: "session_1",
      statuses: [entry],
    };
    expect(statusResult.safeParse(result).success).toBe(true);
    expect(
      statusResult.safeParse({
        ...result,
        statuses: [
          { ...entry, observation: undefined, pollError: "not_found" },
        ],
      }).success,
    ).toBe(true);
    [
      { ...result, statuses: [{ ...entry, pollError: "boom" }] },
      {
        ...result,
        statuses: [{ ...entry, wakes: { ...entry.wakes, delivered: -1 } }],
      },
      { ...result, sessionId: "session_2" },
      { ...result, statuses: Array.from({ length: 6 }, () => entry) },
      {
        ...result,
        statuses: [
          { ...entry, observation: { ...entry.observation, commentText: "x" } },
        ],
      },
    ].forEach((candidate) => {
      expect(statusResult.safeParse(candidate).success).toBe(false);
    });
  });

  it("carries the pull request's address on the last reading alone, and refuses one a client could not open safely", () => {
    const observation = {
      checks: { failed: 0, passed: 1, pending: 0 },
      headSha: "a".repeat(40),
      mergeable: "mergeable",
      observedAt: AT,
      state: "open",
    };
    const withAddress = (webUrl: unknown, target: "link" | "reading") => ({
      method: "pr.status",
      sessionId: "session_1",
      statuses: [
        {
          link: target === "link" ? { ...link, webUrl } : link,
          observation:
            target === "reading" ? { ...observation, webUrl } : observation,
          wakes: { delivered: 0, skipped: 0 },
        },
      ],
    });
    const address = "https://code.example.test:8443/a/b/-/changes/7?tab=1#top";
    const parsed = statusResult.parse(withAddress(address, "reading"));
    expect(parsed.statuses[0]?.observation?.webUrl).toBe(address);
    expect(webUrl.safeParse(address).success).toBe(true);
    expect(webUrl.safeParse(`https://h/${"a".repeat(2038)}`).success).toBe(
      true,
    );
    [
      "http://code.example.test/a/b/pull/7",
      "https://user:secret@code.example.test/a/b/pull/7",
      "https://user@code.example.test/a/b/pull/7",
      String.raw`https://code.example.test\@evil.example.test/a`,
      "//code.example.test/a/b/pull/7",
      "/a/b/pull/7",
      "https://",
      "https://code.example.test/a b",
      "https://code.example.test/a\n",
      "https://code.example.test/\u001B[31m",
      "javascript:alert(1)",
      `https://h/${"a".repeat(2039)}`,
      7,
    ].forEach((candidate) => {
      expect(webUrl.safeParse(candidate).success).toBe(false);
      expect(
        statusResult.safeParse(withAddress(candidate, "reading")).success,
      ).toBe(false);
    });
    expect(statusResult.safeParse(withAddress(address, "link")).success).toBe(
      false,
    );
  });

  it("joins the Node request and result unions, for the operator alone", () => {
    expect(
      localNodeRequestPayloadSchema.safeParse({
        method: "pr.watch",
        parameters: {
          allowedAuthors: ["alice"],
          commandId: "command_1",
          expectedRevision: "1",
          linkId: "prlink_1",
          watching: true,
        },
      }).success,
    ).toBe(true);
    expect(
      localNodeRequestPayloadSchema.safeParse({
        method: "pr.status",
        parameters: { sessionId: "session_1" },
      }).success,
    ).toBe(true);
    expect(
      localNodeSuccessResultSchema.safeParse({
        connections: [connection],
        method: "connection.github.show",
      }).success,
    ).toBe(true);
    expect(agentAccess("connection.github.create")).toBe("human-only");
    // Watching queues turns on the Session: a person's grant alone.
    expect(agentAccess("pr.watch")).toBe("human-only");
    expect(RECEIPT_LIST_FILTER_METHODS).toEqual(
      expect.arrayContaining([
        "connection.github.create",
        "connection.github.revoke",
        "pr.link",
        "pr.unlink",
        "pr.watch",
      ]),
    );
  });

  it("gives a Session tools to link, read and unlink its own pull requests, never to watch them", () => {
    const tools = new Map(
      workerToolDefinitions().map((tool) => [tool.operation, tool]),
    );
    expect(tools.get("pr.link")?.readOnly).toBe(false);
    expect(tools.get("pr.status")?.readOnly).toBe(true);
    expect(tools.get("pr.unlink")?.readOnly).toBe(false);
    expect(tools.has("pr.watch")).toBe(false);
    expect(tools.has("connection.github.create")).toBe(false);
    expect(tools.get("pr.link")?.inputSchema.type).toBe("object");
  });

  it("writes to a pull request only by a previewed merge or rerun confirmation", () => {
    const methods = LOCAL_NODE_REQUEST_METHODS.filter(
      (method) =>
        method.startsWith("pr.") || method.startsWith("connection.github."),
    );
    expect(methods.toSorted()).toEqual([
      "connection.github.create",
      "connection.github.revoke",
      "connection.github.show",
      "pr.checks.log.read",
      "pr.checks.rerun.confirm",
      "pr.checks.rerun.preview",
      "pr.link",
      "pr.merge.confirm",
      "pr.merge.preview",
      "pr.status",
      "pr.unlink",
      "pr.watch",
    ]);
  });
});

describe("check logs and reruns", () => {
  const HEAD = "a".repeat(40);
  const DIGEST = `sha256:${"b".repeat(64)}`;
  const PROOF = "c".repeat(43);

  it("reads a link's failed runs, or one run by ID, and nothing wider", () => {
    expect(logRead.safeParse({ linkId: "prlink_1" }).success).toBe(true);
    expect(
      logRead.safeParse({ checkRunId: 42, linkId: "prlink_1" }).success,
    ).toBe(true);
    [
      {},
      { checkRunId: 0, linkId: "prlink_1" },
      { checkRunId: "42", linkId: "prlink_1" },
      { all: true, linkId: "prlink_1" },
    ].forEach((candidate) => {
      expect(logRead.safeParse(candidate).success).toBe(false);
    });
  });

  it("bounds each tail to 16 KiB, the whole read to 64 KiB and five runs", () => {
    const result = {
      headSha: HEAD,
      linkId: "prlink_1",
      logs: [tail(1, "error: build failed")],
      method: "pr.checks.log.read",
    };
    expect(logReadResult.safeParse(result).success).toBe(true);
    const full = "x".repeat(MAX_PR_CHECK_LOG_TAIL_BYTES);
    expect(
      logReadResult.safeParse({
        ...result,
        logs: [1, 2, 3, 4].map((id) => tail(id, full)),
      }).success,
    ).toBe(true);
    [
      [tail(1, `${full}x`)],
      [1, 2, 3, 4, 5].map((id) => tail(id, full)),
      [1, 2, 3, 4, 5, 6].map((id) => tail(id, "")),
      [tail(1, ""), tail(1, "")],
    ].forEach((logs) => {
      expect(logReadResult.safeParse({ ...result, logs }).success).toBe(false);
    });
  });

  it("previews a rerun bound to the head, the digest and a proof, with one run it reruns at least and the jobs that depend on it", () => {
    expect(
      rerunPreview.safeParse({ commandId: "command_1", linkId: "prlink_1" })
        .success,
    ).toBe(true);
    const preview = {
      actorId: "actor_local_user",
      commandId: "command_1",
      headSha: HEAD,
      inputDigest: DIGEST,
      linkId: "prlink_1",
      method: "pr.checks.rerun.preview",
      proof: PROOF,
      runs: [
        { checkRunId: 1, name: "build", rerun: "supported" },
        { checkRunId: 2, name: "external", rerun: "unsupported" },
      ],
      scope: "job-and-dependents",
      validUntil: AT,
    };
    expect(rerunPreviewResult.safeParse(preview).success).toBe(true);
    const { scope: _scope, ...unscoped } = preview;
    [
      unscoped,
      { ...preview, scope: "job" },
      { ...preview, runs: [] },
      { ...preview, runs: [preview.runs[1]] },
      { ...preview, proof: "short" },
      { ...preview, inputDigest: "b".repeat(64) },
    ].forEach((candidate) => {
      expect(rerunPreviewResult.safeParse(candidate).success).toBe(false);
    });
  });

  it("confirms with the preview's digest, proof and expiry and returns a receipt on the head's rerun stream", () => {
    const confirmation = {
      commandId: "command_1",
      inputDigest: DIGEST,
      linkId: "prlink_1",
      proof: PROOF,
      validUntil: AT,
    };
    expect(rerunConfirm.safeParse(confirmation).success).toBe(true);
    const { proof: _proof, ...unproven } = confirmation;
    expect(rerunConfirm.safeParse(unproven).success).toBe(false);
    const result = {
      actorId: "actor_local_user",
      commandId: "command_1",
      delivery: "new",
      headSha: HEAD,
      inputDigest: DIGEST,
      linkId: "prlink_1",
      method: "pr.checks.rerun.confirm",
      receipt: receiptOf(
        "pr.checks.rerun.confirm",
        { id: "prrerun_1", type: "pr-check-rerun" },
        "1",
      ),
      rerun: [1],
      scope: "job-and-dependents",
    };
    expect(rerunConfirmResult.safeParse(result).success).toBe(true);
    const { scope: _scope, ...unscoped } = result;
    [
      unscoped,
      { ...result, rerun: [] },
      {
        ...result,
        receipt: receiptOf(
          "pr.checks.rerun.confirm",
          { id: "prlink_1", type: "pr-link" },
          "1",
        ),
      },
      {
        ...result,
        receipt: receiptOf(
          "pr.watch",
          { id: "prrerun_1", type: "pr-check-rerun" },
          "1",
        ),
      },
    ].forEach((candidate) => {
      expect(rerunConfirmResult.safeParse(candidate).success).toBe(false);
    });
  });

  it("lets a Session read logs and preview a rerun, and only a person confirm one", () => {
    expect(sessionGroupOf("pr.checks.log.read")).toBe("pulls");
    expect(sessionGroupOf("pr.checks.rerun.preview")).toBe("pulls");
    expect(sessionGroupOf("pr.checks.rerun.confirm")).toBeUndefined();
    expect(agentAccess("pr.checks.rerun.confirm")).toBe("human-only");
    expect(RECEIPT_LIST_FILTER_METHODS).toContain("pr.checks.rerun.confirm");
  });
});
