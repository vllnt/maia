import type { MaiaFeatureSessionToolGroup } from "../feature/descriptor/index.js";

/**
 * The groups a Session's tools load by. A Session starts with the groups the
 * Node shows it and loads an offered one with `session_tools_show`; the
 * summary is what that listing says of a group it has not loaded.
 */
export const SESSION_TOOL_GROUPS = {
  board: {
    summary: "Your Workspace's board: post, claim and finish tasks, threads.",
  },
  browser: {
    summary:
      "Your own headless browser: open, navigate, read by snapshot, act by ref, screenshot.",
  },
  children: {
    summary:
      "Your child Sessions: start, show, steer and stop them, read their turns, answer their questions.",
  },
  core: {
    summary: "This Session's context and its tool groups.",
  },
  fork: {
    summary:
      "Propose a fork or a switch of this Session or a child; a person confirms it.",
  },
  goals: {
    summary:
      "Goals: list yours; set, show, mark, move and clear your child Sessions'.",
  },
  inbox: {
    summary: "Show your user a text they must read, in their inbox.",
  },
  mailbox: {
    summary: "Messages to and from the Sessions of your Workspace.",
  },
  pages: {
    summary:
      "Your Project's Pages: list, show and read history; change the blocks you keep or edit.",
  },
  project: {
    summary: "Your Project: its Sessions, knowledge files and guards.",
  },
  pulls: {
    summary:
      "The pull requests this Session links: link one by its address, read their state, checks and failed check logs, preview a rerun a person confirms, unlink one.",
  },
  queue: {
    summary:
      "Your child Sessions' queued messages and background jobs: list, edit, send now and stop.",
  },
  routines: {
    summary:
      "Your Project's routines: list them, show one with its fires, read its runs.",
  },
  runtime: {
    summary: "Port leases for your Session and the Node's status.",
  },
  secrets: {
    summary: "Ask your user for a secret by name.",
  },
  spawn: {
    summary: "Create a child Session.",
  },
  triggers: {
    summary:
      "Triggers that wake this Session: on another Session's turn or question, or at a time; list, show and cancel them.",
  },
} as const satisfies Readonly<
  Record<MaiaFeatureSessionToolGroup, { readonly summary: string }>
>;

export type SessionToolGroup = keyof typeof SESSION_TOOL_GROUPS;

/** Every group, in the order a listing names them. */
export const SESSION_TOOL_GROUP_IDS = [
  "board",
  "browser",
  "children",
  "core",
  "fork",
  "goals",
  "inbox",
  "mailbox",
  "pages",
  "project",
  "pulls",
  "queue",
  "routines",
  "runtime",
  "secrets",
  "spawn",
  "triggers",
] as const satisfies readonly SessionToolGroup[];
