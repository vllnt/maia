// Bounded, inert prototype data; never a fallback product authority.
export type FixtureView = "empty" | "error" | "live" | "loading";

export type ActivityKind = "assistant" | "command" | "file" | "system";

export type ActivityItem = {
  detail: string;
  id: string;
  kind: ActivityKind;
  label: string;
  time: string;
};

export type SessionFixture = {
  branch: string;
  id: string;
  runtime: "Codex" | "Pi";
  status: "complete" | "interrupted" | "streaming" | "waiting";
  title: string;
  unread: boolean;
};

export type ProjectFixture = {
  id: string;
  name: string;
  path: string;
  sessions: readonly SessionFixture[];
};

export type DiffLine = {
  content: string;
  kind: "added" | "context" | "removed";
  newLine?: number;
  oldLine?: number;
};

export type TerminalLine = {
  id: string;
  kind: "command" | "muted" | "output" | "success";
  text: string;
};

export type PrototypeFixture = {
  approval: {
    capability: string;
    command: string;
    expiresIn: string;
    id: string;
    path: string;
    reason: string;
  };
  authority: "none";
  diff: {
    additions: number;
    deletions: number;
    file: string;
    lines: readonly DiffLine[];
  };
  initialActivity: readonly ActivityItem[];
  node: {
    latencyMs: number;
    mode: "simulated-local-node";
    status: "ready";
    transport: string;
  };
  nodeTerminal: {
    cwd: string;
    lines: readonly TerminalLine[];
    title: string;
  };
  projects: readonly ProjectFixture[];
  source: "synthetic-fixture";
  streamFrames: readonly ActivityItem[];
  terminal: {
    cwd: string;
    lines: readonly TerminalLine[];
    title: string;
  };
};

export const prototypeFixture: PrototypeFixture = {
  approval: {
    capability: "files.write",
    command: "pnpm --filter @maiaos/client test",
    expiresIn: "9 minutes",
    id: "fixture-approval-01",
    path: "/Users/maia/Projects/maia-os/apps/client",
    reason: "Run focused client tests after updating the workspace reducer.",
  },
  authority: "none",
  diff: {
    additions: 6,
    deletions: 2,
    file: "apps/client/src/features/workspace/workspace-model.ts",
    lines: [
      {
        content: "export const activityLimit = 100;",
        kind: "context",
        newLine: 18,
        oldLine: 18,
      },
      {
        content: "  const next = [...state.activity, action.item];",
        kind: "removed",
        oldLine: 19,
      },
      {
        content: "  return { ...state, activity: next };",
        kind: "removed",
        oldLine: 20,
      },
      {
        content: "  const nextActivity = [...state.activity, action.item];",
        kind: "added",
        newLine: 19,
      },
      {
        content: "  return {",
        kind: "added",
        newLine: 20,
      },
      {
        content: "    ...state,",
        kind: "added",
        newLine: 21,
      },
      {
        content: "    activity: nextActivity.slice(-activityLimit),",
        kind: "added",
        newLine: 22,
      },
      {
        content: "  };",
        kind: "added",
        newLine: 23,
      },
    ],
  },
  initialActivity: [
    {
      detail:
        "Mapped the accepted desktop-first surfaces to one Expo Router route.",
      id: "activity-01",
      kind: "assistant",
      label: "Plan updated",
      time: "14:08",
    },
    {
      detail:
        "Read package exports and peer dependencies before choosing imports.",
      id: "activity-02",
      kind: "system",
      label: "Dependencies inspected",
      time: "14:09",
    },
    {
      detail: "apps/client/src/features/workspace/workspace-model.ts",
      id: "activity-03",
      kind: "file",
      label: "File changed",
      time: "14:10",
    },
  ],
  node: {
    latencyMs: 14,
    mode: "simulated-local-node",
    status: "ready",
    transport: "User-only IPC target",
  },
  nodeTerminal: {
    cwd: "~/.maia",
    lines: [
      {
        id: "node-terminal-01",
        kind: "muted",
        text: "Synthetic node terminal fixture — no process or PTY is attached.",
      },
      {
        id: "node-terminal-02",
        kind: "command",
        text: "$ maia status --json",
      },
      {
        id: "node-terminal-03",
        kind: "success",
        text: '{ "status": "ready", "authority": "fixture-only" }',
      },
      {
        id: "node-terminal-04",
        kind: "output",
        text: "Waiting for a future authenticated node-owned terminal projection.",
      },
    ],
    title: "maia-node · fixture",
  },
  projects: [
    {
      id: "project-maia-os",
      name: "maia-os",
      path: "~/Github/maia-os",
      sessions: [
        {
          branch: "main",
          id: "session-client-prototype",
          runtime: "Codex",
          status: "streaming",
          title: "Universal client prototype",
          unread: false,
        },
        {
          branch: "main",
          id: "session-telemetry",
          runtime: "Codex",
          status: "complete",
          title: "Telemetry bootstrap",
          unread: false,
        },
        {
          branch: "docs/architecture",
          id: "session-protocol",
          runtime: "Pi",
          status: "interrupted",
          title: "Protocol inventory",
          unread: true,
        },
      ],
    },
    {
      id: "project-vllnt-ui",
      name: "ui",
      path: "~/Github/ui",
      sessions: [
        {
          branch: "main",
          id: "session-token-audit",
          runtime: "Codex",
          status: "waiting",
          title: "Design token audit",
          unread: true,
        },
      ],
    },
    {
      id: "project-notes",
      name: "product-notes",
      path: "~/Documents/product-notes",
      sessions: [],
    },
  ],
  source: "synthetic-fixture",
  streamFrames: [
    {
      detail:
        "Added a bounded event projection for the visible activity stream.",
      id: "activity-stream-01",
      kind: "assistant",
      label: "Implementation update",
      time: "14:11",
    },
    {
      detail: "pnpm --filter @maiaos/client typecheck",
      id: "activity-stream-02",
      kind: "command",
      label: "Command proposed",
      time: "14:12",
    },
  ],
  terminal: {
    cwd: "~/Github/maia-os",
    lines: [
      {
        id: "terminal-01",
        kind: "muted",
        text: "Synthetic terminal fixture — no process or PTY is attached.",
      },
      {
        id: "terminal-02",
        kind: "command",
        text: "$ pnpm --filter @maiaos/client test",
      },
      {
        id: "terminal-03",
        kind: "success",
        text: "✓ workspace model fixture checks",
      },
      {
        id: "terminal-04",
        kind: "output",
        text: "Ready for a future node-owned terminal projection.",
      },
    ],
    title: "client · fixture",
  },
};
