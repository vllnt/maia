import type { MaiaFeatureSessionToolGroup } from "../feature/descriptor/index.js";

/**
 * Where a group's tools reach, by the scope the Node already authorizes a
 * Session credential in: the Session itself and its own children, its
 * Project, or its Workspace. No Session credential reaches an organisation
 * today, so no group has that scope yet.
 */
export type SessionToolScope = "project" | "session" | "workspace";

/**
 * The groups a Session's tools load by. A Session starts with the groups the
 * Node shows it and loads an offered one with `session_tools_show`; the
 * summary is what that listing says of a group it has not loaded.
 */
export const SESSION_TOOL_GROUPS = {
  board: {
    scope: "workspace",
    summary: "Your Workspace's board: post, claim and finish tasks, threads.",
  },
  children: {
    scope: "session",
    summary:
      "Your child Sessions: show, steer and stop them, read their turns, answer their questions.",
  },
  core: {
    scope: "session",
    summary: "This Session's context and its tool groups.",
  },
  goals: {
    scope: "session",
    summary: "Your child Sessions' goals: set, show, mark, move and clear.",
  },
  mailbox: {
    scope: "workspace",
    summary: "Messages to and from the Sessions of your Workspace.",
  },
  project: {
    scope: "project",
    summary: "Your Project: its Sessions, knowledge files and guards.",
  },
  runtime: {
    scope: "session",
    summary: "Port leases for your Session and the Node's status.",
  },
  secrets: {
    scope: "session",
    summary: "Ask your user for a secret by name.",
  },
  spawn: {
    scope: "session",
    summary: "Create and start child Sessions.",
  },
} as const satisfies Readonly<
  Record<
    MaiaFeatureSessionToolGroup,
    { readonly scope: SessionToolScope; readonly summary: string }
  >
>;

export type SessionToolGroup = keyof typeof SESSION_TOOL_GROUPS;

/** Every group, in the order a listing names them. */
export const SESSION_TOOL_GROUP_IDS = [
  "board",
  "children",
  "core",
  "goals",
  "mailbox",
  "project",
  "runtime",
  "secrets",
  "spawn",
] as const satisfies readonly SessionToolGroup[];
