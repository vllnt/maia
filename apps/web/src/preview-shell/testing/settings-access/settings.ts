import type { SettingsPart, WithParts } from "../../settings";

/**
 * The Settings page from mock data: neutral names, one fixed clock, and every
 * record in the shape of the SDK answer the adapter will map it from. A
 * fixed clock makes a server render and a browser render read the same.
 */
export const SETTINGS_DATA: WithParts<SettingsPart> = {
  browserNodes: [
    {
      current: true,
      name: "Workshop Node",
      origin: "https://node.example.test",
    },
  ],
  connections: [
    {
      connectionId: "connection_alpha_primary",
      executor: "alpha",
      maxConcurrentSessions: 4,
      name: "Primary account",
      state: "enabled",
      usage: {
        account: { email: "primary@example.test", plan: "Team" },
        checkedAt: "2026-11-25T21:58:00Z",
        windows: [
          {
            id: "session",
            kind: "session",
            resetsAt: "2026-11-26T01:00:00Z",
            usedPercent: 42,
            windowMinutes: 300,
          },
          {
            id: "weekly",
            kind: "weekly",
            resetsAt: "2026-11-28T00:00:00Z",
            usedPercent: 83,
            windowMinutes: 10_080,
          },
        ],
      },
    },
    {
      connectionId: "connection_beta_review",
      executor: "beta",
      limitedUntil: "2026-11-25T23:10:00Z",
      maxConcurrentSessions: 2,
      name: "Review account",
      state: "enabled",
      usage: {
        account: { plan: "Standard" },
        checkedAt: "2026-11-25T21:59:00Z",
        windows: [
          {
            id: "session",
            kind: "session",
            resetsAt: "2026-11-25T23:10:00Z",
            usedPercent: 100,
            windowMinutes: 300,
          },
        ],
      },
    },
    {
      connectionId: "connection_gamma_spare",
      executor: "gamma",
      maxConcurrentSessions: 2,
      name: "Spare account",
      state: "disabled",
      usage: {
        checkedAt: "2026-11-24T10:00:00Z",
        unavailable: { reason: "signedOut" },
        windows: [],
      },
    },
    {
      connectionId: "connection_gateway_shared",
      executor: "gateway",
      maxConcurrentSessions: 8,
      name: "Shared gateway",
      state: "enabled",
    },
  ],
  context: {
    actorId: "actor_local_user",
    deviceId: "device_7f3c2a91e0b4",
    expiresAt: "2027-02-23T09:34:00Z",
    issuedAt: "2026-11-25T09:34:00Z",
    nodeId: "node_workshop",
    principal: { id: "client_3b7e91c0a4f2", kind: "client" },
  },
  counts: {
    agents: 4,
    inbox: 3,
    routines: 4,
  },
  node: {
    instanceId: "instance_4d1b8e27",
    lifecycle: "ready",
    profile: "default",
    startedAt: "2026-11-24T08:12:00Z",
    storage: { integrity: "ok", schemaVersion: 88 },
    version: "1.0.0",
  },
  now: Date.parse("2026-11-25T22:00:00Z"),
  pairings: [
    {
      clientId: "client_3b7e91c0a4f2",
      createdAt: "2026-11-25T09:34:00Z",
      expiresAt: "2027-02-23T09:34:00Z",
      pairingId: "pairing_51a7c3e9d0f2",
      role: "operator",
      state: "active",
    },
    {
      clientId: "client_a81d44e6c9b0",
      createdAt: "2026-11-20T14:05:00Z",
      expiresAt: "2026-12-20T14:05:00Z",
      pairingId: "pairing_e2b90a41c7d3",
      role: "operator",
      state: "active",
    },
    {
      createdAt: "2026-11-25T21:52:00Z",
      expiresAt: "2026-11-25T22:08:00Z",
      pairingId: "pairing_9c04e1d27a55",
      role: "reader",
      state: "pending",
    },
    {
      clientId: "client_52e0b7f1d3a8",
      createdAt: "2026-11-10T08:00:00Z",
      expiresAt: "2026-11-17T08:00:00Z",
      pairingId: "pairing_7d16f8a30b94",
      role: "reader",
      state: "expired",
    },
    {
      clientId: "client_c4f19a6e7d20",
      createdAt: "2026-11-02T11:30:00Z",
      expiresAt: "2026-12-02T11:30:00Z",
      pairingId: "pairing_3a85d0e7f6c1",
      role: "operator",
      state: "revoked",
    },
  ],
  panelPasskeys: [
    {
      createdAt: "2026-11-12T10:20:00Z",
      lastUsedAt: "2026-11-25T09:34:00Z",
      name: "Workshop laptop",
      passkeyId: "passkey_8c1f3a07",
      thisDevice: true,
    },
    {
      createdAt: "2026-11-18T07:45:00Z",
      lastUsedAt: "2026-11-24T18:02:00Z",
      name: "Phone",
      passkeyId: "passkey_41d9e6b2",
      thisDevice: false,
    },
    {
      createdAt: "2026-10-30T15:10:00Z",
      name: "Backup key",
      passkeyId: "passkey_f07a52c8",
      thisDevice: false,
    },
  ],
  panelSessions: [
    {
      browser: "Desktop browser",
      current: true,
      device: "Workstation",
      lastActiveAt: "2026-11-25T21:58:00Z",
      sessionId: "session_c91e07a4",
    },
    {
      browser: "Desktop browser",
      current: false,
      device: "Laptop",
      lastActiveAt: "2026-11-25T17:30:00Z",
      sessionId: "session_5d20b8f3",
    },
    {
      browser: "Mobile browser",
      current: false,
      device: "Phone",
      lastActiveAt: "2026-11-24T18:02:00Z",
      sessionId: "session_a7f4c216",
    },
    {
      browser: "Mobile browser",
      current: false,
      device: "Tablet",
      lastActiveAt: "2026-11-18T12:40:00Z",
      sessionId: "session_30be9d58",
    },
  ],
  projects: [
    { id: "pantry", name: "Pantry" },
    { id: "harbor", name: "Harbor" },
    { id: "ledger", name: "Ledger" },
    { id: "sample-app", name: "Sample app" },
  ],
  reach: { state: "off" },
  remembered: true,
  update: {
    available: "1.1.0",
    channel: "canary",
    checkedAt: "2026-11-25T20:00:00Z",
    current: "1.0.0",
    paused: false,
    policy: "notify",
  },
  webhooks: [
    {
      events: ["session.ended", "session.blocked"],
      id: "hook_ops",
      url: "https://hooks.example.com/maia",
    },
    {
      events: ["node.health.changed"],
      id: "hook_pager",
      lastErrorClass: "http_503",
      url: "https://pager.example.com/in",
    },
  ],
  workspaceId: "maia-labs",
  workspaces: [
    { id: "maia-labs", name: "Maia Labs" },
    { id: "personal", name: "Personal" },
    { id: "client-work", name: "Client work" },
  ],
};
