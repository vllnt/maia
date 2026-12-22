import {
  connectionListResultSchema,
  connectionSystemPreviewResultSchema,
  discoverySessionsListResultSchema,
  EXECUTOR_IDS,
  remoteNodeListResultSchema,
} from "@maiaos/protocol";
import type {
  ConnectionDetectResult,
  ConnectionListResult,
  DiscoverySessionsListResult,
  RemoteNodeListResult,
} from "@maiaos/sdk";
import { describe, expect, it } from "vitest";

import { CUSTOM_ENDPOINT_WORDS } from "../../../preview-shell/onboarding";
import { remoteNodeRecord } from "../../../testing/remote-node-fixtures";
import {
  after,
  connectionRecord,
  gatewayRecord,
  HOUR,
  NOW,
} from "../../../testing/usage-fixtures";

import {
  accountPlanOf,
  executorRowsOf,
  factsOf,
  importable,
  importViewOf,
  machinesViewOf,
  projectsViewOf,
} from "./view";

type Discovered = DiscoverySessionsListResult["items"][number];

/** The fixtures build the Node's records field by field and decode them as the SDK does. */
const records = (...values: object[]): ConnectionListResult["items"] =>
  connectionListResultSchema.parse({ items: values, method: "connection.list" })
    .items;

const AT = "2026-11-24T10:00:00.000Z";
const REPO = { gitCommonDirectory: "/code/app/.git", rootPath: "/code/app" };

const session = (
  nativeId: string,
  fields: Partial<Discovered> = {},
): Discovered => ({
  cwd: "/code/app",
  executor: EXECUTOR_IDS.claudeCode,
  lastActivityAt: AT,
  liveness: "ended",
  livenessEvidence: "no-pid-record",
  nativeId,
  orphaned: false,
  repository: REPO,
  sources: ["claude"],
  ...fields,
});

const DISCOVERY: DiscoverySessionsListResult =
  discoverySessionsListResultSchema.parse({
    groups: [
      {
        kind: "repository",
        lastActivityAt: AT,
        repository: REPO,
        sessionCount: 4,
      },
      {
        cwd: "/tmp/scratch",
        kind: "directory",
        lastActivityAt: AT,
        sessionCount: 1,
      },
    ],
    groupsTruncated: false,
    includesContentFields: false,
    items: [
      session("a"),
      session("b", { liveness: "live" }),
      session("c", { adoptedSessionId: "session_c" }),
      session("d", {
        executor: EXECUTOR_IDS.codex,
        liveness: "unknown",
        sources: ["codex"],
      }),
      session("e", { cwd: "/tmp/scratch", repository: undefined }),
    ],
    method: "discovery.sessions.list",
    since: AT,
    sourceErrors: [
      {
        code: "source_unavailable",
        message: "Codex store unreadable",
        source: "codex",
      },
    ],
    sources: ["claude", "codex"],
    summary: {
      bySource: { claude: 4, codex: 1 },
      excluded: { maiaOwned: 0, outsideRoots: 0, subagent: 0 },
      orphaned: 0,
      total: 5,
    },
    truncatedSources: ["claude"],
  });

describe("the Import step", () => {
  it("imports ended sessions, and unknown ones only with the person's word", () => {
    expect(importable(session("x"), false)).toBe(true);
    expect(importable(session("x", { liveness: "live" }), true)).toBe(false);
    expect(importable(session("x", { liveness: "unknown" }), false)).toBe(
      false,
    );
    expect(importable(session("x", { liveness: "unknown" }), true)).toBe(true);
    expect(importable(session("x", { orphaned: true }), true)).toBe(false);
  });

  it("counts each source, groups by repository and says why a directory cannot be a Project", () => {
    const view = importViewOf(DISCOVERY, false);
    expect(view.sources).toMatchObject([
      { id: "claude", label: "Claude Code", sessions: 4, truncated: true },
      {
        error: "Couldn't read this CLI's sessions",
        errorDetail: "Codex store unreadable",
        id: "codex",
        sessions: 1,
      },
    ]);
    expect(view.groups).toMatchObject([
      { importable: 1, key: "/code/app/.git", name: "app", sessions: 4 },
      {
        importable: 0,
        kind: "directory",
        note: "Not a Git repository: a Project needs one",
      },
    ]);
    expect(view.groups[0]?.sources).toEqual([
      { count: 3, executorId: EXECUTOR_IDS.claudeCode },
      { count: 1, executorId: EXECUTOR_IDS.codex },
    ]);
    expect(view.needsAttest).toBe(1);
    expect(importViewOf(DISCOVERY, true).groups[0]?.importable).toBe(2);
    expect(view.missing.length).toBeGreaterThan(0);
    expect(
      view.missing.find(({ label }) => label.includes("Skills"))?.reason,
    ).toBe("Importing a CLI's own configuration isn't available yet.");
  });

  it("suggests the repositories no Project holds", () => {
    expect(projectsViewOf([], DISCOVERY).suggestions).toEqual([
      { name: "app", path: "/code/app" },
    ]);
  });
});

const detection = (
  claude: Partial<ConnectionDetectResult["executors"][0]>,
): ConnectionDetectResult => ({
  executors: [
    {
      auth: "vendor-login",
      binary: {
        found: true,
        onNodePath: true,
        path: "/usr/bin/claude",
        version: "2.1.0",
      },
      connection: {
        connectionId: "conn_claude",
        name: "claude",
        state: "enabled",
      },
      executableApproved: true,
      executor: EXECUTOR_IDS.claudeCode,
      ...claude,
    },
    {
      auth: "none",
      binary: { found: false },
      executableApproved: false,
      executor: EXECUTOR_IDS.codex,
    },
  ],
  method: "connection.detect",
});

/** Each row's approval line, in the Node's order. */
const lines = (result: ConnectionDetectResult) =>
  executorRowsOf(result, [], NOW).map(({ approveCommand }) => approveCommand);

describe("the Executors step", () => {
  it("shows each CLI with its version, sign-in, account and readiness", () => {
    const rows = executorRowsOf(
      detection({}),
      records(
        connectionRecord("conn_claude", "claude", {
          limitedUntil: after(HOUR),
        }),
      ),
      NOW,
    );
    expect(rows).toEqual([
      {
        account: { name: "claude", usable: false },
        approved: true,
        executorId: EXECUTOR_IDS.claudeCode,
        installed: true,
        label: "Claude Code",
        readiness: "account-off",
        signIn: "signed-in",
        version: "2.1.0",
      },
      expect.objectContaining({
        installed: false,
        readiness: "not-installed",
        signIn: "signed-out",
      }),
    ]);
  });

  it("reads a CLI signed out, in red, when its own status or its account's last read says so", () => {
    const enabled = records(connectionRecord("conn_claude", "claude"));
    const refused = records(
      connectionRecord("conn_claude", "claude", {
        usage: {
          checkedAt: AT,
          unavailable: { reason: "signed_out" },
          windows: [],
        },
      }),
    );
    const readiness = (
      result: ConnectionDetectResult,
      accounts: typeof enabled,
    ) => executorRowsOf(result, accounts, NOW).map((row) => row.readiness);
    expect(readiness(detection({ auth: "none" }), enabled)).toEqual([
      "signed-out",
      "not-installed",
    ]);
    expect(readiness(detection({}), refused)[0]).toBe("signed-out");
    expect(readiness(detection({}), enabled)[0]).toBe("ready");
    // An account `maia login` set up keeps its own sign-in: the CLI's is not its.
    const managed = records(
      connectionRecord("conn_managed", "managed", {
        configRoot: { kind: "maia-managed", path: "/home/example/.maia/c" },
      }),
    );
    expect(
      readiness(detection({ auth: "none", connection: undefined }), managed)[0],
    ).toBe("ready");
  });

  it("names the CLI line that plans approving each installed CLI not approved yet, and none for one approved or missing", () => {
    const unapproved = detection({ executableApproved: false });
    const [claude] = unapproved.executors;
    const codexInstalled = {
      ...claude,
      binary: { ...claude.binary, path: "/usr/bin/codex" },
      executor: EXECUTOR_IDS.codex,
    };
    expect(
      lines({ ...unapproved, executors: [claude, codexInstalled] }),
    ).toStrictEqual([
      "maia integration plan claude-code",
      "maia integration plan codex",
    ]);
    expect(lines(detection({}))).toStrictEqual([undefined, undefined]);
  });

  it("words the Node's setup preview per executor", () => {
    const plan = accountPlanOf(
      connectionSystemPreviewResultSchema.parse({
        actorId: "actor_owner",
        commandId: "command_setup",
        expiresAt: after(HOUR),
        inputDigest: `sha256:${"a".repeat(64)}`,
        issuedAt: AT,
        items: [
          {
            auth: "vendor-login",
            connection: {
              action: "create",
              maxConcurrentSessions: 2,
              name: "claude",
            },
            executable: { action: "approve", path: "/usr/bin/claude" },
            executor: EXECUTOR_IDS.claudeCode,
          },
          { auth: "none", executor: EXECUTOR_IDS.codex, reason: "missing" },
        ],
        method: "connection.system.preview",
        proof: "p".repeat(43),
      }),
    );
    expect(plan.lines).toMatchObject([
      {
        detail: "Creates the account claude, approves /usr/bin/claude",
        ready: true,
      },
      { detail: "Left alone: The CLI is not installed", ready: false },
    ]);
  });

  it.each(["settings-endpoint", "env-key-endpoint"] as const)(
    "points a CLI skipped for %s at a gateway Connection, never at its own sign-in",
    (reason) => {
      const plan = accountPlanOf(
        connectionSystemPreviewResultSchema.parse({
          actorId: "actor_owner",
          commandId: "command_setup",
          expiresAt: after(HOUR),
          inputDigest: `sha256:${"a".repeat(64)}`,
          issuedAt: AT,
          items: [
            {
              auth: "custom-endpoint",
              endpoint: {
                credential:
                  reason === "env-key-endpoint" ? "env-key" : "helper",
                host: "gateway.example.com",
              },
              executor: EXECUTOR_IDS.claudeCode,
              reason,
            },
            { auth: "none", executor: EXECUTOR_IDS.codex, reason: "missing" },
          ],
          method: "connection.system.preview",
          proof: "p".repeat(43),
        }),
      );
      expect(plan.lines).toMatchObject([
        { detail: `Left alone: ${CUSTOM_ENDPOINT_WORDS}`, ready: false },
        { detail: "Left alone: The CLI is not installed", ready: false },
      ]);
    },
  );
});

describe("the Machines step and the progress facts", () => {
  const remote: RemoteNodeListResult = remoteNodeListResultSchema.parse({
    method: "node.remote.list",
    nodes: [
      remoteNodeRecord("builder", "ready", {
        executors: [
          {
            executor: EXECUTOR_IDS.codex,
            source: "discovered",
            state: "available",
          },
        ],
        maiaVersion: "0.9.0",
      }),
      remoteNodeRecord("fresh", "install_failed"),
    ],
  });

  it("lists each machine with its state in words", () => {
    expect(machinesViewOf(remote).machines).toEqual([
      {
        executors: ["Codex CLI"],
        name: "builder",
        state: "Ready",
        tone: "ok",
        version: "0.9.0",
      },
      { executors: [], name: "fresh", state: "Install failed", tone: "broken" },
    ]);
    expect(machinesViewOf().machines).toEqual([]);
  });

  it("counts usable accounts, adopted sessions, Projects and ready machines", () => {
    expect(
      factsOf({
        connections: records(
          connectionRecord("a", "a"),
          connectionRecord("b", "b", { state: "disabled" }),
          gatewayRecord("g", "g"),
        ),
        discovery: DISCOVERY,
        now: NOW,
        projects: 2,
        remote,
      }),
    ).toEqual({ adopted: 1, machines: 1, projects: 2, usableAccounts: 1 });
  });
});
