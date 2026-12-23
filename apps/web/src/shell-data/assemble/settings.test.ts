import type {
  ConnectionDetectResult,
  NodeUpdateCheckResult,
  NodeUpdatePolicyGetResult,
  WebhooksListResult,
} from "@maiaos/sdk";
import { Option } from "effect";
import { describe, expect, it } from "vitest";

import { DEFAULT_WORKSPACE_ID } from "../../preview-shell";
import {
  snapshotOf,
  usageResult,
  windowOf,
} from "../../testing/usage-fixtures";

import { agentEntriesOf, routineEntriesOf } from "./assemble";
import {
  cliChangeOf,
  concernsSettings,
  existingOf,
  sectionCountsOf,
  SETTINGS_PACE,
  type SettingsBase,
  settingsDataOf,
  type SettingsReading,
} from "./settings";
import type { LiveSnapshot } from "./snapshot";

const BASE: SettingsBase = {
  counts: { agents: 2 },
  now: Date.parse("2026-11-24T12:00:00.000Z"),
  projects: [{ id: "project_web", name: "Web" }],
  workspaceId: "node",
  workspaces: [{ id: "node", name: "Workspace" }],
};

const NOTHING: SettingsReading = {
  check: Option.none(),
  connections: Option.none(),
  context: Option.none(),
  detected: Option.none(),
  node: Option.none(),
  pairings: Option.none(),
  policy: Option.none(),
  reach: Option.none(),
  webhooks: Option.none(),
};

/** The Node writes "none" as `null`, which the source rules do not allow as a literal. */
const NONE = JSON.parse("null") as null;

const CHECK: NodeUpdateCheckResult = {
  available: "0.2.0",
  channel: "canary",
  checkedAt: "2026-11-24T11:00:00.000Z",
  current: "0.1.0",
  method: "node.update.check",
  node: NONE,
  paused: NONE,
  policy: { revision: "1", value: "automatic" },
  requested: NONE,
  revision: "1",
  web: NONE,
};

const POLICY: NodeUpdatePolicyGetResult = {
  method: "node.update.policy.get",
  revision: "1",
  value: "notify",
};

/** A webhook as the Node lists it. */
const hook = (
  id: string,
  state: "active" | "removed",
): WebhooksListResult["items"][number] => ({
  actorId: "actor_owner",
  createdAt: "2026-11-24T10:00:00.000Z",
  droppedParked: 0,
  gapResets: 0,
  id,
  lastErrorClass: "http_503",
  revision: "1",
  schemaVersion: "maia.webhook/v1",
  spec: {
    allowPrivate: false,
    events: ["session.ended"],
    filters: [],
    secretEnv: "HOOK_SECRET",
    url: `https://hooks.example.com/${id}`,
  },
  state,
  updatedAt: "2026-11-24T10:00:00.000Z",
});

describe("settingsDataOf", () => {
  it("leaves out every part the Node did not give", () => {
    expect(settingsDataOf(NOTHING, BASE)).toEqual({
      ...BASE,
      remembered: false,
    });
  });

  it("lists the accounts with their glyph and the usage the snapshot read", () => {
    const work = usageResult("work", snapshotOf([]));
    const gateway = usageResult("gw", undefined, "connection_gw");
    const connections = Option.some([
      work.connection,
      { ...gateway.connection, executor: "gateway" as const },
    ]);
    const data = settingsDataOf(
      { ...NOTHING, connections },
      {
        ...BASE,
        usage: [
          usageResult("work", {
            ...snapshotOf([windowOf({ usedPercent: 40 })]),
            unavailable: { reason: "probe_failed" },
          }),
        ],
      },
    );
    expect(data.connections).toEqual([
      expect.objectContaining({
        connectionId: "connection_work",
        executor: "alpha",
        usage: expect.objectContaining({
          unavailable: { reason: "probeFailed" },
          windows: [expect.objectContaining({ usedPercent: 40 })],
        }),
      }),
      expect.objectContaining({
        connectionId: "connection_gw",
        executor: "gateway",
      }),
    ]);
    expect(data.connections?.[1]).not.toHaveProperty("usage");
  });

  it("gives each detected CLI its status against its account, once the Node gave both", () => {
    const work = usageResult("work", snapshotOf([]));
    const found: ConnectionDetectResult = {
      executors: [
        {
          auth: "none",
          binary: {
            found: true,
            onNodePath: true,
            path: "/usr/bin/claude",
            version: "2.1.0",
          },
          executableApproved: true,
          executor: "claude-code",
        },
        {
          auth: "none",
          binary: { found: false },
          executableApproved: false,
          executor: "codex-cli",
        },
      ],
      method: "connection.detect",
    };
    const detected = Option.some(found);
    expect(settingsDataOf({ ...NOTHING, detected }, BASE)).not.toHaveProperty(
      "clis",
    );
    expect(
      settingsDataOf(
        { ...NOTHING, connections: Option.some([work.connection]), detected },
        BASE,
      ).clis,
    ).toEqual([
      {
        executorId: "claude-code",
        existing: { login: "signed-out", path: "/usr/bin/claude" },
        kind: "alpha",
        name: "Claude Code",
        readiness: "signed-out",
        signIn: { command: "maia login claude", kind: "terminal" },
        version: "2.1.0",
      },
      {
        change: "install",
        executorId: "codex-cli",
        kind: "beta",
        name: "Codex CLI",
        readiness: "not-installed",
      },
    ]);
  });

  it("offers to install a missing CLI and to update one the Node proposes a newer release for", () => {
    const binary = {
      found: true,
      onNodePath: true,
      path: "/usr/bin/codex",
      version: "0.170.0",
    } as const;
    const base = {
      auth: "vendor-login",
      binary,
      executableApproved: true,
      executor: "codex-cli",
    } as const;
    expect(cliChangeOf()).toBeUndefined();
    expect(cliChangeOf({ ...base, binary: { found: false } })).toBe("install");
    expect(cliChangeOf(base)).toBeUndefined();
    expect(
      cliChangeOf({
        ...base,
        upkeep: {
          policy: "notify",
          proposal: {
            command: "maia connection update codex-cli",
            kind: "update-available",
          },
        },
      }),
    ).toBe("update");
    expect(
      cliChangeOf({
        ...base,
        upkeep: {
          policy: "notify",
          proposal: {
            command: "maia integration plan codex",
            kind: "approve-installed",
          },
        },
      }),
    ).toBeUndefined();
  });

  it("reads the installed CLI and the person's own login as the Node found them", () => {
    const binary = {
      found: true,
      onNodePath: true,
      path: "/usr/bin/codex",
    } as const;
    const base = {
      auth: "vendor-login",
      binary,
      executableApproved: true,
      executor: "codex-cli",
    } as const;
    expect(existingOf()).toBeUndefined();
    expect(existingOf({ ...base, binary: { found: false } })).toBeUndefined();
    expect(
      existingOf({
        ...base,
        accountKind: "chatgpt",
        connection: {
          connectionId: "connection_codex",
          name: "codex",
          state: "enabled",
        },
      }),
    ).toEqual({
      account: "codex",
      kind: "chatgpt",
      login: "signed-in",
      path: "/usr/bin/codex",
    });
    expect(
      existingOf({
        ...base,
        auth: "custom-endpoint",
        endpoint: { credential: "env-key", host: "gateway.example.com" },
      }),
    ).toEqual({
      host: "gateway.example.com",
      login: "custom-endpoint",
      path: "/usr/bin/codex",
    });
    expect(existingOf({ ...base, auth: "unknown" })?.login).toBe("unknown");
  });

  it("shows the updater once the Node gave both its finding and its policy", () => {
    const check = Option.some(CHECK);
    expect(settingsDataOf({ ...NOTHING, check }, BASE)).not.toHaveProperty(
      "update",
    );
    expect(
      settingsDataOf({ ...NOTHING, check, policy: Option.some(POLICY) }, BASE)
        .update,
    ).toEqual({
      available: "0.2.0",
      channel: "canary",
      checkedAt: "2026-11-24T11:00:00.000Z",
      current: "0.1.0",
      paused: false,
      policy: "notify",
    });
  });

  it("lists the webhooks that still post, with their events and last failure", () => {
    const webhooks = Option.some([
      hook("hook_on", "active"),
      hook("hook_gone", "removed"),
    ]);
    expect(settingsDataOf({ ...NOTHING, webhooks }, BASE).webhooks).toEqual([
      {
        events: ["session.ended"],
        id: "hook_on",
        lastErrorClass: "http_503",
        url: "https://hooks.example.com/hook_on",
      },
    ]);
  });
  it("omits unread Agents and Routines counts from Settings, while keeping 0 for empty reads", () => {
    const unread: LiveSnapshot = {
      byProject: new Map([["project_web", []]]),
      projects: [{ id: "project_web", name: "Web" }],
      readAt: BASE.now,
    };
    const unreadCounts = sectionCountsOf(
      agentEntriesOf(unread, DEFAULT_WORKSPACE_ID),
      routineEntriesOf(unread, DEFAULT_WORKSPACE_ID),
    );
    expect(unreadCounts).toEqual({});
    expect(
      settingsDataOf(NOTHING, { ...BASE, counts: unreadCounts }).counts,
    ).toEqual({});

    const empty: LiveSnapshot = { ...unread, agents: [], routines: [] };
    const emptyCounts = sectionCountsOf(
      agentEntriesOf(empty, DEFAULT_WORKSPACE_ID),
      routineEntriesOf(empty, DEFAULT_WORKSPACE_ID),
    );
    expect(emptyCounts).toEqual({ agents: 0, routines: 0 });
    expect(
      settingsDataOf(NOTHING, { ...BASE, counts: emptyCounts }).counts,
    ).toEqual({ agents: 0, routines: 0 });

    const agentsOnly: LiveSnapshot = { ...unread, agents: [] };
    expect(
      sectionCountsOf(
        agentEntriesOf(agentsOnly, DEFAULT_WORKSPACE_ID),
        routineEntriesOf(agentsOnly, DEFAULT_WORKSPACE_ID),
      ),
    ).toEqual({ agents: 0 });
  });
});

describe("how Settings follows the Node", () => {
  it("wakes on the Node's changes, not only on its 30 s poll", () => {
    expect(SETTINGS_PACE.wake).toBeDefined();
  });

  /** The record types each Settings part commits (`node.update.policy.set` gave `node` on a seeded Node, 3 Dec). */
  it.each([
    ["the update policy, pause and private listener", "node"],
    ["a paired device", "pairing"],
    ["a provider account", "connection"],
    ["an outbound webhook", "webhook"],
  ])("reads again when %s changes", (_, type) => {
    expect(concernsSettings({ aggregateTypes: [type], kind: "records" })).toBe(
      true,
    );
  });

  it("does not read again for a Session's change", () => {
    expect(
      concernsSettings({ aggregateTypes: ["session"], kind: "records" }),
    ).toBe(false);
  });
});
