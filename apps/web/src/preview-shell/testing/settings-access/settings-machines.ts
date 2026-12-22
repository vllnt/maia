import { type Machine, THIS_MACHINE_ID } from "../../settings/machines";

/**
 * Test machines on a fixed clock (22:00 UTC on 25 Nov 2026), with reserved
 * example addresses: this machine with live readings, a registered one that
 * is ready, one whose install failed and a removed one. This machine
 * alone has readings, Sessions and sign-ins, as a Node reports them today.
 */
export const SETTINGS_MACHINES: readonly Machine[] = [
  {
    capacity: { active: 2, maximum: 8 },
    executors: [
      {
        id: "claude-code",
        name: "Claude Code",
        signIn: "signed-in",
        state: "available",
      },
      {
        id: "codex-cli",
        name: "Codex CLI",
        reason: "This Node has no account for it",
        signIn: "signed-out",
        state: "unavailable",
      },
    ],
    health: {
      disk: 0.38,
      load: 0.42,
      memory: 0.85,
      observedAt: "2026-11-25T21:59:55Z",
    },
    id: THIS_MACHINE_ID,
    isThis: true,
    name: "This machine",
    profile: "default",
    sessions: [
      {
        executor: "Claude Code",
        href: "/preview?project=p1&session=session_0412",
        id: "session_0412",
        startedAt: "2026-11-25T20:41:00Z",
        state: "running",
        title: "Fix the flaky export test",
      },
      {
        executor: "Claude Code",
        href: "/preview?project=p1&session=session_0415",
        id: "session_0415",
        startedAt: "2026-11-25T21:05:00Z",
        state: "waiting",
        title: "Review the docs pass",
      },
    ],
    state: "online",
    transport: { kind: "local" },
    update: {
      node: "workshop",
      paused: false,
      state: "recorded",
      version: "0.1.0-canary.70",
    },
    version: "0.1.0-canary.70",
  },
  {
    executors: [
      { id: "claude-code", name: "Claude Code", state: "available" },
      { id: "codex-cli", name: "Codex CLI", state: "available" },
    ],
    id: "build-box",
    isThis: false,
    name: "build-box",
    profile: "ci",
    revision: "3",
    state: "ready",
    transport: { host: "ops@build.example.test", kind: "ssh" },
    update: {
      node: "build-box",
      paused: true,
      pauseReason: "Soak",
      state: "recorded",
    },
    version: "0.1.0-canary.69",
  },
  {
    error: "linger is off for the user",
    executors: [],
    id: "lab",
    isThis: false,
    name: "lab",
    profile: "default",
    revision: "1",
    state: "install-failed",
    transport: { host: "lab.example.test", kind: "ssh" },
  },
  {
    executors: [],
    id: "old-box",
    isThis: false,
    name: "old-box",
    profile: "default",
    remaining: ["~/.maia/sign-ins"],
    revision: "5",
    state: "removed",
    transport: { host: "old.example.test", kind: "ssh" },
  },
];
